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
    const url = new URL(req.url);
    const token = url.pathname.split("/").pop();

    if (!token) {
      throw new Error("Missing share token");
    }

    // Find share link
    const { data: shareLink, error: shareError } =
      await supabase
        .from("share_links")
        .select("*")
        .eq("token", token)
        .single();

    if (shareError || !shareLink) {
      throw new Error("Invalid share link");
    }

    // Check whether link is enabled
    if (!shareLink.enabled) {
      throw new Error("Share link is disabled");
    }

    // Check expiry
    if (
      shareLink.expires_at &&
      new Date(shareLink.expires_at) < new Date()
    ) {
      throw new Error("Share link has expired");
    }

    // Get catalog
    const { data: catalog, error: catalogError } =
      await supabase
        .from("catalogs")
        .select("id, name, pdf_url")
        .eq("id", shareLink.catalog_id)
        .single();

    if (catalogError || !catalog) {
      throw new Error("Catalog not found");
    }

    if (!catalog.pdf_url) {
      throw new Error("Catalog PDF is not ready");
    }

    // Create temporary signed PDF URL
    const { data: signedData, error: signedError } =
      await supabase.storage
        .from("catalogs")
        .createSignedUrl(
          catalog.pdf_url,
          60 * 60
        );

    if (signedError || !signedData?.signedUrl) {
      throw new Error("Failed to create PDF URL");
    }

    return new Response(
      JSON.stringify({
        success: true,
        catalogId: catalog.id,
        catalogName: catalog.name,
        pdfUrl: signedData.signedUrl,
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
        status: 400,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  }
});