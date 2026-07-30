// supabase/functions/products-list/index.ts
//
// Day 5 — GET /products-list?q=&category=&page=&pageSize=
// Returns paginated products for the caller's own company (enforced by
// RLS — the query below doesn't need to filter by company_id manually,
// the database does it automatically based on the caller's JWT).

import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const SIGNED_URL_TTL_SECONDS = 60 * 60; // 1 hour, per spec section 6

Deno.serve(async (req) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

  if (req.method !== "GET") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: req.headers.get("Authorization")! } },
    });

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const url = new URL(req.url);
    const q = url.searchParams.get("q")?.trim() ?? "";
    const category = url.searchParams.get("category")?.trim() ?? "";
    const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
    const pageSize = Math.min(
      1000,
      Math.max(
        1,
        parseInt(url.searchParams.get("pageSize") ?? "1000", 10) || 1000
      )
    );
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = supabase
      .from("products")
      .select("*, product_images(*)", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, to);

    if (q) {
      query = query.ilike("name", `%${q}%`);
    }
    if (category) {
      query = query.eq("category", category);
    }

    const { data: products, error, count } = await query;

    if (error) {
      return new Response(JSON.stringify({ error: error.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Sign every product's images. Done in parallel per product so a
    // page of 20 products with 5 images each doesn't serialize 100
    // round trips one-by-one.
    const items = await Promise.all(
      (products ?? []).map(async (p: any) => {
        const images = await Promise.all(
          (p.product_images ?? [])
            .sort((a: any, b: any) => a.position - b.position)
            .map(async (img: any) => {
              const { data: signed } = await supabase.storage
                .from("product-images")
                .createSignedUrl(img.storage_url, SIGNED_URL_TTL_SECONDS);
              return {
                id: img.id,
                url: signed?.signedUrl ?? null,
                position: img.position,
              };
            })
        );

        return {
          id: p.id,
          name: p.name,
          category: p.category,
          brand: p.brand,
          description: p.description,
          price: p.price,
          unit: p.unit,
          sku: p.sku,
          stock: p.in_stock, // bridged to match the frontend's current `stock` field name
          images,
          image: images[0]?.url ?? null, // bridged: frontend's current Product type expects a single `image`
        };
      })
    );

    return new Response(
      JSON.stringify({
        items,
        total: count ?? items.length,
        page,
        pageSize,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});