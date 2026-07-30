import { createClient } from "jsr:@supabase/supabase-js@2";

import {
  corsHeaders,
  handleCors,
} from "../_shared/cors.ts";

const SUPABASE_URL =
  Deno.env.get("SUPABASE_URL")!;

const SUPABASE_ANON_KEY =
  Deno.env.get("SUPABASE_ANON_KEY")!;

Deno.serve(async (req) => {
  const preflight = handleCors(req);

  if (preflight) return preflight;

  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({
        error: "Method not allowed",
      }),
      {
        status: 405,
        headers: {
          ...corsHeaders,
          "Content-Type":
            "application/json",
        },
      }
    );
  }

  try {
    const supabase =
      createClient(
        SUPABASE_URL,
        SUPABASE_ANON_KEY,
        {
          global: {
            headers: {
              Authorization:
                req.headers.get(
                  "Authorization"
                )!,
            },
          },
        }
      );

    const {
      data: { user },
    } =
      await supabase.auth.getUser();

    console.log("Authenticated user:", user?.id);

    if (!user) {
      return new Response(
        JSON.stringify({
          error: "Unauthorized",
        }),
        {
          status: 401,
          headers: {
            ...corsHeaders,
            "Content-Type":
              "application/json",
          },
        }
      );
    }

    const body =
      await req.json();

    const {
      name,
      description,
      config,
      productIds,
    } = body;

    const {
      data: company,
    } = await supabase
      .from("companies")
      .select("id")
      .eq("user_id", user.id)
      .single();

    if (!company) {
      return new Response(
        JSON.stringify({
          error:
            "Company not found",
        }),
        {
          status: 404,
          headers: {
            ...corsHeaders,
            "Content-Type":
              "application/json",
          },
        }
      );
    }

    const insertResult = await supabase
    .from("catalogs")
    .insert({
      company_id: company.id,
      name,
      description,
      config,
      status: "queued",
    })
    .select();

  console.log("========== CATALOG INSERT ==========");
  console.log(JSON.stringify(insertResult, null, 2));
  console.log("====================================");

  if (insertResult.error) {
    return new Response(
      JSON.stringify(insertResult.error, null, 2),
      {
        status: 400,
        headers: {
          ...corsHeaders,
          "Content-Type": "application/json",
        },
      }
    );
  }

  const catalog = insertResult.data![0];

    if (
      productIds &&
      productIds.length
    ) {
      const rows =
        productIds.map(
          (
            id: string,
            index: number
          ) => ({
            catalog_id:
              catalog.id,

            product_id: id,

            position:
              index + 1,
          })
        );

      await supabase
        .from(
          "catalog_products"
        )
        .insert(rows);
    }

    await supabase
      .from("jobs")
      .insert({
        catalog_id:
          catalog.id,

        status: "queued",
      });

    return new Response(
      JSON.stringify(catalog),
      {
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type":
            "application/json",
        },
      }
    );
  } catch (err) {
    console.error(err);

    return new Response(
      JSON.stringify({
        error:
          "Internal server error",
      }),
      {
        status: 500,
        headers: {
          ...corsHeaders,
          "Content-Type":
            "application/json",
        },
      }
    );
  }
});