// supabase/functions/company-setup/index.ts
//
// Day 4 — Handles:
//   POST   /company-setup   -> create the caller's company (first-time setup)
//   PATCH  /company-setup   -> update the caller's company
// Both accept multipart/form-data so an optional logo file can be attached
// in the same request. Fields (form fields, not JSON body):
//   name          (required on POST)
//   industry      (optional)
//   brandColor    (optional, hex string e.g. "#1A56DB")
//   logo          (optional file: png/jpg/svg)

import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const MAX_LOGO_BYTES = 5 * 1024 * 1024; // 5MB, matches the `assets` bucket limit
const ALLOWED_LOGO_TYPES = ["image/png", "image/jpeg", "image/svg+xml"];

function companyToResponse(row: any) {
  return {
    id: row.id,
    name: row.name,
    industry: row.industry,
    logoUrl: row.logo_url,
    brandColor: row.brand_color,

    email: row.email,
    phone: row.phone,
    website: row.website,
    address: row.address,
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

    if (
      req.method !== "GET" &&
      req.method !== "POST" &&
      req.method !== "PATCH"
    ) {
      return new Response(
        JSON.stringify({
          error: "Method not allowed",
        }),
        {
          status: 405,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json",
          },
        }
      );
    }

    // ---------------------------------------------------------------
// GET — return the current user's company
// ---------------------------------------------------------------

if (req.method === "GET") {
  const { data, error } = await supabase
    .from("companies")
    .select("*")
    .eq("user_id", user.id)
    .single();

    let logoUrl = null;

    if (data.logo_url) {
      const { data: signed } =
        await supabase.storage
          .from("assets")
          .createSignedUrl(
            data.logo_url,
            60 * 60
          );
    
      logoUrl =
        signed?.signedUrl ?? null;
    }

  if (error || !data) {
    return new Response(
      JSON.stringify({
        error: "Company not found",
      }),
      {
        status: 404,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  }

  return new Response(
    JSON.stringify({
      id: data.id,
      name: data.name,
      industry: data.industry,
      brandColor: data.brand_color,
      logoUrl,
  
      email: data.email,
      phone: data.phone,
      website: data.website,
      address: data.address,
    }),
    {
      status: 200,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
      },
    }
  );
}

      const form = await req.formData();

      const name = form.get("name")?.toString();
      const industry = form.get("industry")?.toString() ?? null;
      const brandColor = form.get("brandColor")?.toString() ?? undefined;
      const logoFile = form.get("logo") as File | null;

      const email = form.get("email")?.toString() ?? null;
      const phone = form.get("phone")?.toString() ?? null;
      const website = form.get("website")?.toString() ?? null;
      const address = form.get("address")?.toString() ?? null;    if (req.method === "POST" && !name) {
      return new Response(JSON.stringify({ error: "name is required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ---------------------------------------------------------------
    // POST — create the company row first (so we have an id for the
    // logo's storage path), then upload the logo if one was sent,
    // then patch logo_url onto the row we just created.
    // ---------------------------------------------------------------
    if (req.method === "POST") {
      const insertPayload: Record<string, unknown> = {
        user_id: user.id,
        name,
      
        email,
        phone,
        website,
        address,
      };
      if (industry !== null) insertPayload.industry = industry;
      if (brandColor) insertPayload.brand_color = brandColor;

      const { data: company, error: insertError } = await supabase
        .from("companies")
        .insert(insertPayload)
        .select()
        .single();

      if (insertError) {
        // unique violation on user_id means a company already exists for this user
        const status = insertError.code === "23505" ? 409 : 400;
        return new Response(JSON.stringify({ error: insertError.message }), {
          status,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      let logoUrl: string | null = null;
      if (logoFile) {
        const uploadResult = await uploadLogo(supabase, company.id, logoFile);
        if ("error" in uploadResult) {
          return new Response(JSON.stringify({ error: uploadResult.error }), {
            status: 400,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        logoUrl = uploadResult.path;

        await supabase
          .from("companies")
          .update({ logo_url: logoUrl })
          .eq("id", company.id);
        company.logo_url = logoUrl;
      }

      return new Response(JSON.stringify(companyToResponse(company)), {
        status: 201,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ---------------------------------------------------------------
    // PATCH — update only the fields that were actually sent.
    // ---------------------------------------------------------------
    const { data: existing, error: fetchError } = await supabase
      .from("companies")
      .select("*")
      .eq("user_id", user.id)
      .single();

    if (fetchError || !existing) {
      return new Response(
        JSON.stringify({ error: "Company not found for this user" }),
        { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const updatePayload: Record<string, unknown> = {};

    if (name) updatePayload.name = name;
    if (form.has("industry")) updatePayload.industry = industry;
    if (brandColor) updatePayload.brand_color = brandColor;
    
    if (form.has("email")) updatePayload.email = email;
    if (form.has("phone")) updatePayload.phone = phone;
    if (form.has("website")) updatePayload.website = website;
    if (form.has("address")) updatePayload.address = address;    if (logoFile) {
      const uploadResult = await uploadLogo(supabase, existing.id, logoFile);
      if ("error" in uploadResult) {
        return new Response(JSON.stringify({ error: uploadResult.error }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      updatePayload.logo_url = uploadResult.path;
    }

    const { data: updated, error: updateError } = await supabase
      .from("companies")
      .update(updatePayload)
      .eq("id", existing.id)
      .select()
      .single();

    if (updateError) {
      return new Response(JSON.stringify({ error: updateError.message }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify(companyToResponse(updated)), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error(err);
    return new Response(
      JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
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

async function uploadLogo(
  supabase: ReturnType<typeof createClient>,
  companyId: string,
  file: File
): Promise<{ path: string } | { error: string }> {
  if (!ALLOWED_LOGO_TYPES.includes(file.type)) {
    return { error: `Unsupported file type: ${file.type}` };
  }
  if (file.size > MAX_LOGO_BYTES) {
    return { error: "Logo file exceeds 5MB limit" };
  }

  const ext = file.name.split(".").pop() || "png";
  const path = `${companyId}/assets/logo/${crypto.randomUUID()}.${ext}`;

  const { error } = await supabase.storage
    .from("assets")
    .upload(path, file, { contentType: file.type, upsert: false });

  if (error) return { error: error.message };
  return { path };
}