/**
 * Shopify API Routes
 * Local mirror of api/shopify.js: the same-origin Storefront GraphQL proxy.
 */

import type { Express, NextFunction, Request, Response } from "express";

const MAX_REQUESTS_PER_MINUTE = 60;
const RATE_LIMIT_WINDOW_MS = 60_000;
const SHOPIFY_STOREFRONT_API_VERSION = "2024-01";
const MAX_QUERY_CHARS = 16_000;
const MAX_VARIABLES_CHARS = 16_000;
const requestLog = new Map<string, number[]>();

function withRateLimit(req: Request, res: Response, next: NextFunction) {
  const key = req.ip || req.headers["x-forwarded-for"]?.toString() || "unknown";
  const now = Date.now();
  const requests = (requestLog.get(key) || []).filter((timestamp) => now - timestamp < RATE_LIMIT_WINDOW_MS);

  if (requests.length >= MAX_REQUESTS_PER_MINUTE) {
    return res.status(429).json({ error: "Too many requests" });
  }

  requests.push(now);
  requestLog.set(key, requests);
  next();
}

function sendUpstreamError(res: Response, logMessage: string, error: unknown) {
  console.error(logMessage, error);
  return res.status(502).json({ error: "Shopify request failed" });
}

function normalizeStoreDomain(value: unknown): string {
  return String(value || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/g, "");
}

export function registerShopifyRoutes(app: Express) {
  app.use("/api/shopify", withRateLimit);

  app.post("/api/shopify", async (req: Request, res: Response) => {
    try {
      // Server configuration only; never a host supplied by the caller.
      const storeDomain = normalizeStoreDomain(
        process.env.SHOPIFY_STORE_URL || process.env.SHOPIFY_STORE_DOMAIN,
      );
      const accessToken = String(process.env.SHOPIFY_STOREFRONT_TOKEN || "").trim();
      const query = req.body?.query;
      const variables = req.body?.variables;

      if (!storeDomain || !accessToken) {
        return res.status(500).json({ error: "Shopify proxy is not configured" });
      }

      if (typeof query !== "string" || query.trim() === "") {
        return res.status(400).json({ error: "Missing GraphQL query" });
      }

      if (
        query.length > MAX_QUERY_CHARS ||
        JSON.stringify(variables ?? null).length > MAX_VARIABLES_CHARS
      ) {
        return res.status(413).json({ error: "GraphQL request too large" });
      }

      const endpoint = `https://${storeDomain}/api/${SHOPIFY_STOREFRONT_API_VERSION}/graphql.json`;
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Storefront-Access-Token": accessToken,
        },
        body: JSON.stringify({ query, variables }),
      });

      const body = await upstream.text();
      const requestId = upstream.headers.get("x-request-id");

      if (requestId) {
        res.setHeader("x-shopify-request-id", requestId);
      }

      return res.status(upstream.status).type("application/json").send(body);
    } catch (error) {
      return sendUpstreamError(res, "Error proxying Shopify GraphQL:", error);
    }
  });
}
