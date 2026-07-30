// supabase/functions/products-crud/index.ts
//
// Day 6 — Handles:
//   POST   /products-crud         -> create a product (+ up to 5 images)
//   PATCH  /products-crud/:id     -> update a product (+ optionally add images)
// DELETE is Day 7 — not in this file yet.
//
// Expects multipart/form-data:
//   name, category, brand, description, price, unit, sku, inStock  (text fields)
//   images   (one or more files — up to 5 total per product)
//
// NOTE on image compression: the spec calls for resizing to 800px/WebP via
// the `sharp` library — that's a native Node binary and does NOT run in
// Deno Edge Functions. There's no drop-in equivalent here yet; images are
// currently stored as uploaded, just validated for type/size. Flagging
// this honestly rather than pretending compression is happening — see the
// note at the bottom of this file for the real fix.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // matches product-images bucket limit
const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_IMAGES_PER_PRODUCT = 5;

function productToResponse(row: any, images: { id: string; url: string | null; position: number }[]) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    brand: row.brand,
    description: row.description,
    price: row.price,
    unit: row.unit,
    sku: row.sku,
    stock: row.in_stock,
    images,
    image: images[0]?.url ?? null,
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

    if (req.method === "POST") {
      return await handleCreate(supabase, company.id, req);
    }
    if (req.method === "PATCH") {
      const productId = new URL(req.url).pathname.split("/").filter(Boolean).pop();
      if (!productId) {
        return new Response(JSON.stringify({ error: "Product id missing in URL" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return await handleUpdate(supabase, company.id, productId, req);
    }
    if (req.method === "DELETE") {
      const productId = new URL(req.url).pathname.split("/").filter(Boolean).pop();
      if (!productId) {
        return new Response(JSON.stringify({ error: "Product id missing in URL" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return await handleDelete(supabase, company.id, productId);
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

async function handleCreate(supabase: any, companyId: string, req: Request) {
  const form = await req.formData();
  const name = form.get("name")?.toString();

  if (!name) {
    return new Response(JSON.stringify({ error: "name is required" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const files = form.getAll("images").filter((f) => f instanceof File) as File[];
  if (files.length > MAX_IMAGES_PER_PRODUCT) {
    return new Response(
      JSON.stringify({ error: `Maximum ${MAX_IMAGES_PER_PRODUCT} images per product` }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  for (const f of files) {
    const validation = validateImage(f);
    if (validation) {
      return new Response(JSON.stringify({ error: validation }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  }

  const insertPayload = {
    company_id: companyId,
    name,
    category: form.get("category")?.toString() ?? null,
    brand: form.get("brand")?.toString() ?? null,
    description: form.get("description")?.toString() ?? null,
    price: form.get("price") ? Number(form.get("price")) : null,
    unit: form.get("unit")?.toString() ?? "Per Piece",
    sku: form.get("sku")?.toString() ?? null,
    in_stock: form.get("inStock") ? form.get("inStock")?.toString() === "true" : true,
  };

  const { data: product, error: insertError } = await supabase
    .from("products")
    .insert(insertPayload)
    .select()
    .single();

  if (insertError) {
    return new Response(JSON.stringify({ error: insertError.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const images = await uploadProductImages(supabase, companyId, product.id, files, 0);

  return new Response(JSON.stringify(productToResponse(product, images)), {
    status: 201,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function handleUpdate(supabase: any, companyId: string, productId: string, req: Request) {
  // RLS also enforces this, but checking explicitly here lets us return a
  // clean 404 instead of a generic RLS-filtered "0 rows updated".
  const { data: existing, error: fetchError } = await supabase
    .from("products")
    .select("*, product_images(*)")
    .eq("id", productId)
    .eq("company_id", companyId)
    .single();

  if (fetchError || !existing) {
    return new Response(JSON.stringify({ error: "Product not found" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const form = await req.formData();
  const updatePayload: Record<string, unknown> = {};

  if (form.has("name")) updatePayload.name = form.get("name")?.toString();
  if (form.has("category")) updatePayload.category = form.get("category")?.toString();
  if (form.has("brand")) updatePayload.brand = form.get("brand")?.toString();
  if (form.has("description")) updatePayload.description = form.get("description")?.toString();
  if (form.has("price")) updatePayload.price = Number(form.get("price"));
  if (form.has("unit")) updatePayload.unit = form.get("unit")?.toString();
  if (form.has("sku")) updatePayload.sku = form.get("sku")?.toString();
  if (form.has("inStock")) updatePayload.in_stock = form.get("inStock")?.toString() === "true";
  updatePayload.updated_at = new Date().toISOString();

  const { data: updated, error: updateError } = await supabase
    .from("products")
    .update(updatePayload)
    .eq("id", productId)
    .select()
    .single();

  if (updateError) {
    return new Response(JSON.stringify({ error: updateError.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const files = form.getAll("images").filter((f) => f instanceof File) as File[];
  const existingCount = (existing.product_images ?? []).length;

  if (existingCount + files.length > MAX_IMAGES_PER_PRODUCT) {
    return new Response(
      JSON.stringify({
        error: `Product already has ${existingCount} image(s); adding ${files.length} would exceed the ${MAX_IMAGES_PER_PRODUCT}-image limit`,
      }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  for (const f of files) {
    const validation = validateImage(f);
    if (validation) {
      return new Response(JSON.stringify({ error: validation }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  }

  const newImages = await uploadProductImages(supabase, companyId, productId, files, existingCount);

  // Re-sign any pre-existing images too, so the response is complete.
  const allImages = [
    ...(await Promise.all(
      (existing.product_images ?? []).map(async (img: any) => {
        const { data: signed } = await supabase.storage
          .from("product-images")
          .createSignedUrl(img.storage_url, 3600);
        return { id: img.id, url: signed?.signedUrl ?? null, position: img.position };
      })
    )),
    ...newImages,
  ];

  return new Response(JSON.stringify(productToResponse(updated, allImages)), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function handleDelete(supabase: any, companyId: string, productId: string) {
  const { data: existing, error: fetchError } = await supabase
    .from("products")
    .select("*, product_images(*)")
    .eq("id", productId)
    .eq("company_id", companyId)
    .single();

  if (fetchError || !existing) {
    return new Response(JSON.stringify({ error: "Product not found" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Remove the actual files from storage first. The `product_images` DB
  // rows get cleaned up automatically by the `on delete cascade` foreign
  // key once the product row is deleted below — but storage objects are
  // NOT covered by that cascade, so they'd otherwise leak forever.
  const paths = (existing.product_images ?? []).map((img: any) => img.storage_url);
  if (paths.length > 0) {
    const { error: removeError } = await supabase.storage
      .from("product-images")
      .remove(paths);
    if (removeError) {
      console.error("Failed to remove storage objects:", removeError.message);
      // Don't block deletion over a storage cleanup failure — log and continue.
    }
  }

  const { error: deleteError } = await supabase
    .from("products")
    .delete()
    .eq("id", productId)
    .eq("company_id", companyId);

  if (deleteError) {
    return new Response(JSON.stringify({ error: deleteError.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ success: true, id: productId }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function validateImage(file: File): string | null {
  if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
    return `Unsupported image type: ${file.type}`;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return `Image exceeds 3MB limit: ${file.name}`;
  }
  return null;
}

async function uploadProductImages(
  supabase: any,
  companyId: string,
  productId: string,
  files: File[],
  startPosition: number
) {
  const results = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const ext = file.name.split(".").pop() || "jpg";
    const path = `${companyId}/products/${productId}/${crypto.randomUUID()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from("product-images")
      .upload(path, file, { contentType: file.type, upsert: false });

    if (uploadError) {
      console.error("Image upload failed:", uploadError.message);
      continue; // don't fail the whole product save over one bad image
    }

    const position = startPosition + i;
    const { data: imgRow, error: imgInsertError } = await supabase
      .from("product_images")
      .insert({ product_id: productId, storage_url: path, position })
      .select()
      .single();

    if (imgInsertError) {
      console.error("product_images insert failed:", imgInsertError.message);
      continue;
    }

    const { data: signed } = await supabase.storage
      .from("product-images")
      .createSignedUrl(path, 3600);

    results.push({ id: imgRow.id, url: signed?.signedUrl ?? null, position });
  }
  return results;
}

// ---------------------------------------------------------------------
// Image compression note (spec section 6 asks for resize-to-800px + WebP
// via `sharp`, which is Node-native and unavailable in Deno):
// Real fix, pick one when this becomes a priority:
//   1. Use a pure-JS/WASM image library that runs in Deno, e.g.
//      https://deno.land/x/imagescript — resize + re-encode before upload.
//   2. Move image processing to the PDF Worker (Day 13+), which is already
//      a Node.js service and can use `sharp` natively — have the Edge
//      Function upload the raw image, then a small worker job resizes it
//      and replaces the object.
// Until one of these is in place, the 3MB per-image bucket limit is the
// only real ceiling on storage usage — fine for beta, worth revisiting
// before the 1GB free-tier storage bucket fills up.
// ---------------------------------------------------------------------