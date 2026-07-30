import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsHeaders, handleCors } from "../_shared/cors.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const MAX_FILE_SIZE = 5 * 1024 * 1024;

const ALLOWED_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
];

const SIGNED_URL_TTL = 60 * 60;

Deno.serve(async (req) => {
  const preflight = handleCors(req);
  if (preflight) return preflight;

  try {
    const supabase = createClient(
      SUPABASE_URL,
      SUPABASE_ANON_KEY,
      {
        global: {
          headers: {
            Authorization: req.headers.get("Authorization")!,
          },
        },
      }
    );

    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return response(
        401,
        {
          error: "Unauthorized",
        }
      );
    }

    const { data: company } = await supabase
      .from("companies")
      .select("id")
      .eq("user_id", user.id)
      .single();

    if (!company) {
      return response(
        404,
        {
          error: "Company not found",
        }
      );
    }

    if (req.method === "GET") {
      return await listSupplierLogos(
        supabase,
        company.id
      );
    }

    if (req.method === "POST") {
      return await uploadSupplierLogo(
        supabase,
        company.id,
        req
      );
    }

    if (req.method === "DELETE") {
      const id = new URL(req.url)
        .pathname
        .split("/")
        .pop();

      return await deleteSupplierLogo(
        supabase,
        company.id,
        id!
      );
    }

    return response(
      405,
      {
        error: "Method not allowed",
      }
    );
  } catch (err) {
    console.error(err);

    return response(
      500,
      {
        error: "Internal Server Error",
      }
    );
  }
});

function response(
  status: number,
  body: unknown
) {
  return new Response(
    JSON.stringify(body),
    {
      status,
      headers: {
        ...corsHeaders,
        "Content-Type":
          "application/json",
      },
    }
  );
}


async function listSupplierLogos(
    supabase: any,
    companyId: string
  ) {
    const { data, error } =
      await supabase
        .from("supplier_logos")
        .select("*")
        .eq("company_id", companyId)
        .order("brand");
  
    if (error)
      return response(400, error);
  
    const items = await Promise.all(
      (data ?? []).map(async (logo: any) => {
        const { data: signed } =
          await supabase.storage
            .from("assets")
            .createSignedUrl(
              logo.asset_path,
              SIGNED_URL_TTL
            );
  
        return {
          id: logo.id,
          brand: logo.brand,
          image:
            signed?.signedUrl ??
            null,
        };
      })
    );
  
    return response(200, items);
  }


  async function uploadSupplierLogo(
    supabase: any,
    companyId: string,
    req: Request
  ) {
    const form =
      await req.formData();
  
    const brand =
      form.get("brand")?.toString();
  
    const file =
      form.get("file") as File;
  
    if (!brand)
      return response(
        400,
        {
          error:
            "brand required",
        }
      );
  
    if (!file)
      return response(
        400,
        {
          error:
            "file required",
        }
      );
  
    if (
      !ALLOWED_TYPES.includes(
        file.type
      )
    ) {
      return response(
        400,
        {
          error:
            "Unsupported file",
        }
      );
    }
  
    if (
      file.size >
      MAX_FILE_SIZE
    ) {
      return response(
        400,
        {
          error:
            "File too large",
        }
      );
    }
  
    const ext =
      file.name.split(".").pop() ??
      "png";
  
    const path =
      `${companyId}/supplier-logos/${brand}.${ext}`;


        // Check if a logo already exists for this brand
  const { data: existing } = await supabase
  .from("supplier_logos")
  .select("*")
  .eq("company_id", companyId)
  .eq("brand", brand)
  .maybeSingle();

// Remove old storage file if replacing
if (existing) {
  await supabase.storage
    .from("assets")
    .remove([existing.asset_path]);
}

// Upload new logo
const { error: uploadError } =
  await supabase.storage
    .from("assets")
    .upload(path, file, {
      contentType: file.type,
      upsert: true,
    });

if (uploadError) {
  return response(400, {
    error: uploadError.message,
  });
}

let logo;

if (existing) {
  const { data, error } =
    await supabase
      .from("supplier_logos")
      .update({
        asset_path: path,
      })
      .eq("id", existing.id)
      .select()
      .single();

  if (error)
    return response(400, error);

  logo = data;
} else {
  const { data, error } =
    await supabase
      .from("supplier_logos")
      .insert({
        company_id: companyId,
        brand,
        asset_path: path,
      })
      .select()
      .single();

  if (error)
    return response(400, error);

  logo = data;
}

const { data: signed } =
  await supabase.storage
    .from("assets")
    .createSignedUrl(
      path,
      SIGNED_URL_TTL
    );

return response(201, {
  id: logo.id,
  brand: logo.brand,
  image: signed?.signedUrl ?? null,
});
}


async function deleteSupplierLogo(
    supabase: any,
    companyId: string,
    id: string
  ) {
    const { data: logo } =
      await supabase
        .from("supplier_logos")
        .select("*")
        .eq("company_id", companyId)
        .eq("id", id)
        .single();
  
    if (!logo) {
      return response(404, {
        error: "Logo not found",
      });
    }
  
    await supabase.storage
      .from("assets")
      .remove([logo.asset_path]);
  
    await supabase
      .from("supplier_logos")
      .delete()
      .eq("id", id);
  
    return response(200, {
      success: true,
    });
  }