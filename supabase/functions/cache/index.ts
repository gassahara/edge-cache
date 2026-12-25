/**
 * edge-cache - TTL cache (memory + Postgres)
 *
 * Endpoints:
 * - POST /cache/get        - Retrieve cached data
 * - POST /cache/set        - Store data with TTL
 * - POST /cache/invalidate - Clear cache entries
 * - GET  /cache/stats      - Cache statistics
 * - GET  /cache/health     - Service health
 *
 * Share code, not a deployment: the deployer provides the database
 * schema (shared_cache, columns as used below), authentication,
 * JWT verification, and rate limiting.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// ============================================================================
// CORS HEADERS
// ============================================================================

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Request-ID",
  "Access-Control-Max-Age": "86400"
};

// ============================================================================
// ERROR CLASSES
// ============================================================================

class AppError extends Error {
  constructor(
    message: string,
    public statusCode: number = 500,
    public errorCode: string = "INTERNAL_ERROR",
    public details?: any
  ) {
    super(message);
    this.name = this.constructor.name;
  }
}

class ValidationError extends AppError {
  constructor(message: string, details?: any) {
    super(message, 400, "VALIDATION_ERROR", details);
  }
}

class NotFoundError extends AppError {
  constructor(key: string) {
    super(`Cache entry not found: ${key}`, 404, "CACHE_MISS");
  }
}

// ============================================================================
// LOGGING
// ============================================================================

function log(level: number, message: string, meta?: any) {
  const levels = ["ERROR", "WARN", "INFO", "DEBUG", "TRACE"];
  const levelName = levels[level] || "UNKNOWN";
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), level: levelName, message, ...meta }));
}

function generateRequestId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
}

// ============================================================================
// RESPONSE HELPERS
// ============================================================================

function createSuccessResponse(data: any, requestId: string, startTime: number) {
  return {
    success: true,
    data,
    meta: { requestId, duration: Date.now() - startTime, timestamp: new Date().toISOString() }
  };
}

function createErrorResponse(error: AppError | Error, requestId: string) {
  const statusCode = error instanceof AppError ? error.statusCode : 500;
  const response = {
    success: false,
    error: error instanceof AppError 
      ? { message: error.message, code: error.errorCode, details: error.details }
      : { message: error.message || "An unexpected error occurred", code: "INTERNAL_ERROR" },
    meta: { requestId, timestamp: new Date().toISOString() }
  };
  return { response, statusCode };
}

// ============================================================================
// IN-MEMORY CACHE (Request-scoped)
// ============================================================================

const memoryCache = new Map<string, CacheEntry>();

interface CacheEntry {
  data: any;
  timestamp: number;
  ttl: number;
  tags: string[];
}

// ============================================================================
// TYPES
// ============================================================================

interface CacheGetRequest {
  key: string;
  useMemory?: boolean;      // Check in-memory first (default: true)
  useDatabase?: boolean;    // Check database if memory miss (default: true)
}

interface CacheSetRequest {
  key: string;
  data: any;
  ttl_seconds?: number;     // Default: 2592000 (30 days)
  tags?: string[];          // For tag-based invalidation
  project?: string;         // string
}

interface CacheInvalidateRequest {
  keys?: string[];          // Specific keys to invalidate
  pattern?: string;         // Pattern to match (e.g., "product:31:*")
  tags?: string[];          // Invalidate by tags
  project?: string;         // Invalidate all for a project
  older_than_hours?: number; // Invalidate entries older than N hours
}

// ============================================================================
// SUPABASE CLIENT
// ============================================================================

const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_SERVICE_KEY = Deno.env.get("PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("PLACEHOLDER_APP_SUPABASE_SERVICE_ROLE_KEY") || "";

if (!SUPABASE_SERVICE_KEY) {
  console.error("[ERROR] PLACEHOLDER_SUPABASE_SERVICE_ROLE_KEY not set");
}

let supabaseClient: any = null;

function getSupabaseClient() {
  if (!supabaseClient) {
    supabaseClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  }
  return supabaseClient;
}

// ============================================================================
// CACHE OPERATIONS
// ============================================================================

async function getFromMemory(key: string): Promise<any | null> {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  
  const now = Date.now();
  if (now > entry.timestamp + entry.ttl * 1000) {
    memoryCache.delete(key);
    return null;
  }
  
  log(4, `[CACHE] Memory hit for ${key}`);
  return entry.data;
}

async function getFromDatabase(key: string): Promise<any | null> {
  try {
    const { data, error } = await getSupabaseClient()
      .from('shared_cache')
      .select('data, expires_at')
      .eq('cache_key', key)
      .gt('expires_at', new Date().toISOString())
      .single();
    
    if (error || !data) {
      if (error?.code !== 'PGRST116') { // Not found is OK
        log(1, `[CACHE] DB lookup error: ${error.message}`);
      }
      return null;
    }
    
    // Update access stats (fire and forget)
    getSupabaseClient()
      .from('shared_cache')
      .update({ 
        access_count: (data.access_count || 0) + 1,
        last_accessed_at: new Date().toISOString()
      })
      .eq('cache_key', key)
      .then(() => {});
    
    log(4, `[CACHE] Database hit for ${key}`);
    return data.data;
    
  } catch (e: any) {
    log(1, `[CACHE] Database error: ${e.message}`);
    return null;
  }
}

async function setInMemory(key: string, data: any, ttl: number, tags: string[]): Promise<void> {
  memoryCache.set(key, {
    data,
    timestamp: Date.now(),
    ttl,
    tags
  });
}

async function setInDatabase(key: string, data: any, ttl: number, tags: string[], project: string): Promise<void> {
  try {
    const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
    
    const { error } = await getSupabaseClient()
      .from('shared_cache')
      .upsert({
        cache_key: key,
        project,
        data,
        tags: tags || [],
        expires_at: expiresAt,
        created_at: new Date().toISOString()
      }, { onConflict: 'cache_key' });
    
    if (error) {
      log(1, `[CACHE] DB store error: ${error.message}`);
    } else {
      log(4, `[CACHE] Stored ${key} in database`);
    }
  } catch (e: any) {
    log(1, `[CACHE] DB store exception: ${e.message}`);
  }
}

async function invalidateInMemory(keys: string[]): Promise<void> {
  for (const key of keys) {
    memoryCache.delete(key);
  }
}

async function invalidateInDatabase(
  keys: string[], 
  pattern: string | null, 
  tags: string[],
  project: string | null,
  olderThanHours: number | null
): Promise<number> {
  try {
    let query = getSupabaseClient().from('shared_cache').delete();
    
    // Build query based on parameters
    if (keys.length > 0) {
      query = query.in('cache_key', keys);
    } else if (pattern) {
      // Use ILIKE for pattern matching
      query = query.ilike('cache_key', pattern.replace('*', '%'));
    } else if (tags.length > 0) {
      // Check if tags overlap
      query = query.overlaps('tags', tags);
    } else if (project) {
      query = query.eq('project', project);
    } else if (olderThanHours) {
      const cutoff = new Date(Date.now() - olderThanHours * 60 * 60 * 1000).toISOString();
      query = query.lt('created_at', cutoff);
    } else {
      // No filters - don't delete everything
      log(2, `[CACHE] Invalidation requested with no filters`);
      return 0;
    }
    
    const { error, count } = await query;
    
    if (error) {
      log(1, `[CACHE] Invalidation error: ${error.message}`);
      return 0;
    }
    
    log(2, `[CACHE] Invalidated ${count} entries`);
    return count || 0;
    
  } catch (e: any) {
    log(1, `[CACHE] Invalidation exception: ${e.message}`);
    return 0;
  }
}

async function getCacheStats(): Promise<any> {
  const memorySize = memoryCache.size;
  
  let dbStats = { total: 0, by_project: {}, expiring_soon: 0 };
  
  try {
    // Total entries
    const { count: total, error: totalError } = await getSupabaseClient()
      .from('shared_cache')
      .select('*', { count: 'exact', head: true });
    
    if (!totalError) dbStats.total = total || 0;
    
    // By project
    const { data: projectData, error: projectError } = await getSupabaseClient()
      .from('shared_cache')
      .select('project, count')
      .group('project');
    
    if (!projectError && projectData) {
      for (const row of projectData) {
        dbStats.by_project[row.project] = row.count;
      }
    }
    
    // Expiring in next hour
    const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { count: expiringCount, error: expiringError } = await getSupabaseClient()
      .from('shared_cache')
      .select('*', { count: 'exact', head: true })
      .lt('expires_at', soon);
    
    if (!expiringError) dbStats.expiring_soon = expiringCount || 0;
    
  } catch (e: any) {
    log(1, `[CACHE] Stats error: ${e.message}`);
  }
  
  return {
    memory: { entries: memorySize },
    database: dbStats,
    timestamp: new Date().toISOString()
  };
}

// ============================================================================
// HANDLERS
// ============================================================================

async function handleGet(req: CacheGetRequest, requestId: string, startTime: number): Promise<Response> {
  log(4, `[CACHE] GET ${req.key}`, { requestId });
  
  if (!req.key) {
    throw new ValidationError("Missing required parameter: key");
  }
  
  const useMemory = req.useMemory !== false;
  const useDatabase = req.useDatabase !== false;
  
  let data: any = null;
  let source: string = 'miss';
  
  // Check memory first
  if (useMemory) {
    data = await getFromMemory(req.key);
    if (data !== null) {
      source = 'memory';
    }
  }
  
  // Check database if memory miss
  if (data === null && useDatabase) {
    data = await getFromDatabase(req.key);
    if (data !== null) {
      source = 'database';
      // Populate memory cache for next time
      await setInMemory(req.key, data, 300, []); // 5 min in-memory TTL
    }
  }
  
  if (data === null) {
    throw new NotFoundError(req.key);
  }
  
  return new Response(
    JSON.stringify(createSuccessResponse({ data, source }, requestId, startTime)),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleSet(req: CacheSetRequest, requestId: string, startTime: number): Promise<Response> {
  log(4, `[CACHE] SET ${req.key}`, { requestId, ttl: req.ttl_seconds || 2592000 });
  
  if (!req.key) {
    throw new ValidationError("Missing required parameter: key");
  }
  
  if (req.data === undefined) {
    throw new ValidationError("Missing required parameter: data");
  }
  
  const ttl = req.ttl_seconds || 2592000; // 30 days default
  const tags = req.tags || [];
  const project = req.project || 'shared';
  
  // Store in both layers
  await setInMemory(req.key, req.data, Math.min(ttl, 300), tags); // Max 5 min in memory
  await setInDatabase(req.key, req.data, ttl, tags, project);
  
  return new Response(
    JSON.stringify(createSuccessResponse({ 
      key: req.key, 
      ttl_seconds: ttl,
      expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
      project
    }, requestId, startTime)),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleInvalidate(req: CacheInvalidateRequest, requestId: string, startTime: number): Promise<Response> {
  log(2, `[CACHE] INVALIDATE`, { requestId, pattern: req.pattern, tags: req.tags });
  
  const keys = req.keys || [];
  
  // Invalidate in memory (only if specific keys provided)
  if (keys.length > 0) {
    await invalidateInMemory(keys);
  }
  
  // Invalidate in database
  const deletedCount = await invalidateInDatabase(
    keys,
    req.pattern || null,
    req.tags || [],
    req.project || null,
    req.older_than_hours || null
  );
  
  return new Response(
    JSON.stringify(createSuccessResponse({ 
      invalidated: deletedCount,
      keys: keys.length,
      pattern: req.pattern || null,
      tags: req.tags || null
    }, requestId, startTime)),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleStats(requestId: string): Promise<Response> {
  const stats = await getCacheStats();
  
  return new Response(
    JSON.stringify(createSuccessResponse(stats, requestId, Date.now())),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

async function handleHealth(requestId: string): Promise<Response> {
  // Test database connectivity
  let dbStatus = "unknown";
  try {
    const { error } = await getSupabaseClient()
      .from('shared_cache')
      .select('id', { count: 'exact', head: true });
    dbStatus = error ? "error" : "connected";
  } catch (e) {
    dbStatus = "error";
  }
  
  const health = {
    status: dbStatus === "connected" ? "healthy" : "degraded",
    version: "1.0.0",
    database: dbStatus,
    memory_entries: memoryCache.size,
    timestamp: new Date().toISOString()
  };
  
  return new Response(
    JSON.stringify(createSuccessResponse(health, requestId, Date.now())),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

// ============================================================================
// MAIN SERVER
// ============================================================================

serve(async (req: Request) => {
  const startTime = Date.now();
  const requestId = req.headers.get("X-Request-ID") || generateRequestId();
  
  log(2, `[BOOT] cache invoked: ${req.method} ${req.url}`, { requestId });
  
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace("/cache", "").replace(/^\//, "");
    
    switch (path) {
      case "health": {
        return await handleHealth(requestId);
      }
      
      case "stats": {
        return await handleStats(requestId);
      }
      
      case "get": {
        if (req.method !== "POST") throw new ValidationError("Use POST for get");
        const body = await req.json();
        return await handleGet(body, requestId, startTime);
      }
      
      case "set": {
        if (req.method !== "POST") throw new ValidationError("Use POST for set");
        const body = await req.json();
        return await handleSet(body, requestId, startTime);
      }
      
      case "invalidate": {
        if (req.method !== "POST") throw new ValidationError("Use POST for invalidate");
        const body = await req.json();
        return await handleInvalidate(body, requestId, startTime);
      }
      
      default: {
        throw new ValidationError(`Unknown endpoint: ${path}`);
      }
    }
    
  } catch (error: any) {
    log(0, `[ERROR] ${error.message}`, { requestId, stack: error.stack });
    const { response, statusCode } = createErrorResponse(error, requestId);
    
    return new Response(
      JSON.stringify(response),
      { status: statusCode, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

log(2, "[BOOT] cache function loaded and ready");
