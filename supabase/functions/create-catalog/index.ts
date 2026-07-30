import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

Deno.serve(async (req) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

  const supabase = createClient(
    SUPABASE_URL,
    SUPABASE_ANON_KEY,
    {
      global: {
        headers: {
          Authorization: req.headers.get("Authorization") ?? "",
        },
      },
    }
  );

  try {
    // Authenticate user
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    console.log("Authenticated user:", user);

    if (userError || !user) {
      return new Response(
        JSON.stringify({
          error: "Unauthorized",
        }),
        {
          status: 401,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          },
        }
      );
    }

    const body = await req.json();

    const {
      companyId,
      name,
      description,
      theme,
      settings,
      productIds,
      edition,
      contact,
    } = body;

    // Create catalog
    const {
      data: catalog,
      error: catalogError,
    } = await supabase
      .from("catalogs")
      .insert({
        company_id: companyId,
        name: name ?? "Untitled Catalog",
        description: description ?? "",
        status: "draft",
        page_count: 0,
        pdf_url: null,
        config: {
          theme,
        },
        settings,
      })
      .select()
      .single();

    if (catalogError) throw catalogError;

    // Update company contact info
    const { error: companyError } = await supabase
      .from("companies")
      .update({
        email: contact?.email ?? null,
        phone: contact?.phone ?? null,
        website: contact?.website ?? null,
        address: contact?.address ?? null,
      })
      .eq("id", companyId);

    if (companyError) throw companyError;

    // Insert catalog products
    const catalogProducts = productIds.map(
      (id: string, index: number) => ({
        catalog_id: catalog.id,
        product_id: id,
        position: index + 1,
      })
    );

    const { error: productError } = await supabase
      .from("catalog_products")
      .insert(catalogProducts);

    if (productError) throw productError;

    // Create generation job
    const {
      data: job,
      error: jobError,
    } = await supabase
      .from("jobs")
      .insert({
        catalog_id: catalog.id,
        status: "queued",
      })
      .select()
      .single();

    if (jobError) throw jobError;

    return new Response(
      JSON.stringify({
        success: true,
        catalogId: catalog.id,
        jobId: job.id,
      }),
      {
        status: 201,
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
        error: e instanceof Error ? e.message : "Unknown error",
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