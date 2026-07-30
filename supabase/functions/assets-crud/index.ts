// supabase/functions/assets-crud/index.ts
//
// Day 8 — Handles:
//   GET    /assets-crud          -> list this company's branding assets
//   POST   /assets-crud          -> upload a new asset (file + tag)
//   DELETE /assets-crud/:id      -> delete an asset (storage + row)
//
// `tag` must be one of: logo, banner, background, other (matches the DB
// check constraint). The frontend currently sends "Logo"/"Banner" etc.
// (capitalized) — this function lowercases on the way in and capitalizes
// on the way out, so neither side has to change today.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const MAX_ASSET_BYTES = 5 * 1024 * 1024; // matches `assets` bucket limit
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const VALID_TAGS = [
  "logo",
  "banner",
  "background",
  "supplier_logo",
  "other",
];

const SIGNED_URL_TTL_SECONDS = 60 * 60;

function toResponseShape(row: any, url: string | null) {
  return {
    id: row.id,
    name: row.name,
    type: row.tag.charAt(0).toUpperCase() + row.tag.slice(1),
    brand: row.brand,
    image: url,
  };
}

Deno.serve(async (req) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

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

    if (req.method === "GET") {
      return await handleList(supabase, company.id);
    }
    if (req.method === "POST") {
      return await handleCreate(supabase, company.id, req);
    }
    if (req.method === "DELETE") {
      const assetId = new URL(req.url).pathname.split("/").filter(Boolean).pop();
      if (!assetId) {
        return new Response(JSON.stringify({ error: "Asset id missing in URL" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return await handleDelete(supabase, company.id, assetId);
    }

    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

async function handleList(supabase: any, companyId: string) {
  const { data: assets, error } = await supabase
    .from("assets")
    .select("*")
    .eq("company_id", companyId)
    .order("created_at", { ascending: false });

  if (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const items = await Promise.all(
    (assets ?? []).map(async (a: any) => {
      const { data: signed } = await supabase.storage
        .from("assets")
        .createSignedUrl(a.storage_url, SIGNED_URL_TTL_SECONDS);
      return toResponseShape(a, signed?.signedUrl ?? null);
    })
  );

  return new Response(JSON.stringify(items), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function handleCreate(supabase: any, companyId: string, req: Request) {
  const form = await req.formData();
  const file = form.get("file") as File | null;
  const name = form.get("name")?.toString();
  const brand =
  form.get("brand")?.toString() ?? null;
  const tagRaw = form.get("tag")?.toString() ?? form.get("type")?.toString();

  if (!file) {
    return new Response(JSON.stringify({ error: "No file provided (field name: file)" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (!name) {
    return new Response(JSON.stringify({ error: "name is required" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const tag = tagRaw?.toLowerCase();
  if (!tag || !VALID_TAGS.includes(tag)) {
    return new Response(
      JSON.stringify({ error: `tag must be one of: ${VALID_TAGS.join(", ")}` }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  if (!ALLOWED_TYPES.includes(file.type)) {
    return new Response(JSON.stringify({ error: `Unsupported file type: ${file.type}` }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (file.size > MAX_ASSET_BYTES) {
    return new Response(JSON.stringify({ error: "File exceeds 5MB limit" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const ext = file.name.split(".").pop() || "png";
  const path = `${companyId}/assets/${tag}/${crypto.randomUUID()}.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from("assets")
    .upload(path, file, { contentType: file.type, upsert: false });

  if (uploadError) {
    return new Response(JSON.stringify({ error: uploadError.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: asset, error: insertError } = await supabase
    .from("assets")
    .insert({
      company_id: companyId,
      name,
      tag,
      brand,
      storage_url: path,
    })
    .select()
    .single();

  if (insertError) {
    return new Response(JSON.stringify({ error: insertError.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: signed } = await supabase.storage
    .from("assets")
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);

  return new Response(JSON.stringify(toResponseShape(asset, signed?.signedUrl ?? null)), {
    status: 201,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
    
  });
}

async function handleDelete(supabase: any, companyId: string, assetId: string) {
  const { data: existing, error: fetchError } = await supabase
    .from("assets")
    .select("*")
    .eq("id", assetId)
    .eq("company_id", companyId)
    .single();

  if (fetchError || !existing) {
    return new Response(JSON.stringify({ error: "Asset not found" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { error: removeError } = await supabase.storage
    .from("assets")
    .remove([existing.storage_url]);
  if (removeError) {
    console.error("Failed to remove storage object:", removeError.message);
  }

  const { error: deleteError } = await supabase
    .from("assets")
    .delete()
    .eq("id", assetId)
    .eq("company_id", companyId);

  if (deleteError) {
    return new Response(JSON.stringify({ error: deleteError.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ success: true, id: assetId }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
