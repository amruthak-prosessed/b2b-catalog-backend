import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

Deno.serve(async (req) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

  try {
    const body = await req.json();

    const catalogId = body.catalogId;

    if (!catalogId) {
      throw new Error("Missing catalog id");
    }

    // -------------------------
    // Check Catalog Exists
    // -------------------------

    const { data: catalog, error: catalogError } =
      await supabase
        .from("catalogs")
        .select("id")
        .eq("id", catalogId)
        .single();

    if (catalogError || !catalog) {
      throw new Error("Catalog not found");
    }

    // -------------------------
    // Generate Secure Token
    // -------------------------

    const token = crypto.randomUUID();

    // Link expires in 7 days
    const expiresAt = new Date();

    expiresAt.setDate(
      expiresAt.getDate() + 7
    );

    // -------------------------
    // Create Share Link
    // -------------------------

    const {
      data: shareLink,
      error: shareError,
    } = await supabase
      .from("share_links")
      .insert({
        catalog_id: catalogId,
        token,
        enabled: true,
        expires_at: expiresAt.toISOString(),
      })
      .select()
      .single();

    if (shareError) {
      throw shareError;
    }

    // -------------------------
    // Response
    // -------------------------

    return new Response(
      JSON.stringify({
        success: true,
        token: shareLink.token,
        expiresAt: shareLink.expires_at,
      }),
      {
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );

  } catch (e) {
    console.error(e);

    return new Response(
      JSON.stringify({
        success: false,
        error:
          e instanceof Error
            ? e.message
            : "Unknown error",
      }),
      {
        status: 500,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  }
});