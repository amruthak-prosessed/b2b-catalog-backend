// supabase/functions/products-import/index.ts
//
// Day 7 — POST /products-import
// Expects multipart/form-data with a single field "file" containing a CSV.
//
// Expected CSV headers (case-insensitive, order doesn't matter):
//   name, category, brand, description, price, unit, sku, inStock
// Only `name` is required. Unknown extra columns are ignored.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { parse } from "jsr:@std/csv";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const MAX_ROWS = 1000; // sane upper bound so one bad file can't hang the function

Deno.serve(async (req) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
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

    const { data: company, error: companyError } = await supabase
      .from("companies")
      .select("id")
      .eq("user_id", user.id)
      .single();

    if (companyError || !company) {
      return new Response(
        JSON.stringify({ error: "No company found for this user — finish setup first" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const form = await req.formData();
    const file = form.get("file") as File | null;

    if (!file) {
      return new Response(JSON.stringify({ error: "No file provided (field name: file)" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (!file.name.toLowerCase().endsWith(".csv")) {
      return new Response(JSON.stringify({ error: "File must be a .csv" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const text = await file.text();
    let rows: Record<string, string>[];
    try {
      rows = parse(text, { skipFirstRow: true, trimLeadingSpace: true }) as unknown as Record<
        string,
        string
      >[];
    } catch (parseErr) {
      return new Response(
        JSON.stringify({ error: `Failed to parse CSV: ${(parseErr as Error).message}` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    if (rows.length > MAX_ROWS) {
      return new Response(
        JSON.stringify({ error: `Too many rows — max ${MAX_ROWS} per import` }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const errors: { row: number; reason: string }[] = [];
    const validRows: Record<string, unknown>[] = [];

    rows.forEach((row, idx) => {
      const get = (key: string) => {
        // case-insensitive header lookup
        const match = Object.keys(row).find((k) => k.toLowerCase() === key.toLowerCase());
        return match ? row[match]?.trim() : undefined;
      };

      const name = get("name");
      if (!name) {
        errors.push({ row: idx + 2, reason: "Missing required field: name" }); // +2: header is row 1
        return;
      }

      const priceRaw = get("price");
      let price: number | null = null;
      if (priceRaw) {
        const parsedPrice = Number(priceRaw);
        if (Number.isNaN(parsedPrice)) {
          errors.push({ row: idx + 2, reason: `Invalid price: "${priceRaw}"` });
          return;
        }
        price = parsedPrice;
      }

      const inStockRaw = get("inStock") ?? get("in_stock");
      const inStock =
        inStockRaw === undefined || inStockRaw === ""
          ? true
          : ["true", "1", "yes", "y"].includes(inStockRaw.toLowerCase());

      validRows.push({
        company_id: company.id,
        name,
        category: get("category") || null,
        brand: get("brand") || null,
        description: get("description") || null,
        price,
        unit: get("unit") || "Per Piece",
        sku: get("sku") || null,
        in_stock: inStock,
      });
    });

    let insertedCount = 0;
    if (validRows.length > 0) {
      const { data: inserted, error: insertError } = await supabase
        .from("products")
        .insert(validRows)
        .select("id");

      if (insertError) {
        return new Response(JSON.stringify({ error: insertError.message }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      insertedCount = inserted?.length ?? 0;
    }

    return new Response(
      JSON.stringify({
        totalRows: rows.length,
        insertedCount,
        failedCount: errors.length,
        errors,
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
