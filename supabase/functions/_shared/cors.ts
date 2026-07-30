// supabase/functions/_shared/cors.ts
//
// Every Edge Function needs these headers so the browser (running on
// localhost:3000 or your real domain) is allowed to call it directly.
// Without this, every request from the frontend fails with a CORS error
// before it even reaches your function code.

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
};

// Call this first in every function to handle the browser's preflight
// OPTIONS request. If you skip this, every real request will be preceded
// by a failed OPTIONS request and the browser will block the real one.
export function handleCors(req: Request): Response | null {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  return null;
}