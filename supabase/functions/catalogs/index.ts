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
    const catalogId = url.pathname.split("/").pop();

    if (!catalogId) {
      throw new Error("Missing catalog id");
    }

    // -------------------------
    // Catalog
    // -------------------------

    const { data: catalogs, error: catalogError } = await supabase
      .from("catalogs")
      .select("*")
      .eq("id", catalogId);

    if (catalogError) throw catalogError;

    if (!catalogs?.length) {
      throw new Error("Catalog not found");
    }

    const catalog = catalogs[0];

    // -------------------------
    // Company
    // -------------------------

    const { data: companies, error: companyError } = await supabase
      .from("companies")
      .select("*")
      .eq("id", catalog.company_id);

    if (companyError) throw companyError;

    const company = companies?.[0] ?? null;

    // -------------------------
    // Catalog Products
    // -------------------------

    const { data: catalogProducts, error: cpError } = await supabase
      .from("catalog_products")
      .select("*")
      .eq("catalog_id", catalogId)
      .order("position");

    if (cpError) throw cpError;

    const productIds =
      catalogProducts?.map((item) => item.product_id) ?? [];

    let suppliers: any[] = [];

    if (productIds.length > 0) {
      // -------------------------
      // Products
      // -------------------------

      const {
        data: productData,
        error: productError,
      } = await supabase
        .from("products")
        .select("*")
        .in("id", productIds);

      if (productError) throw productError;

      // -------------------------
      // Product Images
      // -------------------------

      const {
        data: imageData,
        error: imageError,
      } = await supabase
        .from("product_images")
        .select("*")
        .in("product_id", productIds);

      if (imageError) throw imageError;

      // -------------------------
      // Supplier Logos
      // -------------------------

      const brands = [
        ...new Set((productData ?? []).map((p) => p.brand)),
      ];

      const {
        data: supplierLogos,
        error: supplierError,
      } = await supabase
        .from("supplier_logos")
        .select("*")
        .in("brand", brands);

      if (supplierError) throw supplierError;

      // -------------------------
      // Merge Product Data
      // -------------------------

      const products =
        productData?.map((product) => ({
          ...product,

          image_url:
            imageData?.find(
              (img) => img.product_id === product.id
            )?.storage_url ?? null,

          supplier_logo:
            supplierLogos?.find(
              (logo) => logo.brand === product.brand
            )?.asset_path ?? null,
        })) ?? [];

      // -------------------------
      // Group By Supplier
      // -------------------------

      const supplierMap = new Map<string, any>();

      for (const product of products) {
        let supplier = supplierMap.get(product.brand);

        if (!supplier) {
          supplier = {
            brand: product.brand,
            logo: product.supplier_logo,
            categories: [],
          };

          supplierMap.set(product.brand, supplier);
        }

        // -------------------------
        // Group By Category
        // -------------------------

        let category = supplier.categories.find(
          (c: any) => c.name === product.category
        );

        if (!category) {
          category = {
            name: product.category,
            products: [],
          };

          supplier.categories.push(category);
        }

        category.products.push(product);
      }

      suppliers = Array.from(supplierMap.values());
    }

    // -------------------------
    // Signed PDF URL
    // -------------------------

    let signedPdfUrl: string | null = null;

    if (catalog.pdf_url) {
      const { data, error } = await supabase.storage
        .from("catalogs")
        .createSignedUrl(catalog.pdf_url, 60 * 60);

      if (!error) {
        signedPdfUrl = data.signedUrl;
      }
    }

    // -------------------------
    // Response
    // -------------------------

    return new Response(
      JSON.stringify({
        success: true,
        catalog,
        company,
        suppliers,
        pdf_url: signedPdfUrl,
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