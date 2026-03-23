#!/usr/bin/env node

// Content extractor — fetches a URL and converts it to readable markdown
// Uses jsdom + @mozilla/readability + turndown

import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import TurndownService from "turndown";
import { gfm } from "turndown-plugin-gfm";

const FETCH_TIMEOUT = 15_000;
const MAX_HTML_SIZE = 5 * 1024 * 1024; // 5 MB

function usage() {
  console.error(`Usage: content.js <url>

Fetches a URL and extracts the main content as readable markdown.

Environment:
  TAVILY_API_KEY  Used if SEARCH_PROVIDER=tavily or only Tavily key is set
  No API key needed for direct fetch (default).`);
}

function createTurndown() {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
  });
  td.use(gfm);

  // Remove script/style/nav elements
  td.remove(["script", "style", "nav", "footer", "header"]);

  return td;
}

async function extractContent(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (compatible; OpenClaw/1.0; +https://github.com/openclaw)",
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT),
    redirect: "follow",
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("text/html") && !contentType.includes("xhtml")) {
    throw new Error(`Not an HTML page (content-type: ${contentType})`);
  }

  const html = await res.text();

  if (html.length > MAX_HTML_SIZE) {
    throw new Error(
      `Page too large (${(html.length / 1024 / 1024).toFixed(1)} MB, max ${MAX_HTML_SIZE / 1024 / 1024} MB)`
    );
  }

  const dom = new JSDOM(html, { url });
  const reader = new Readability(dom.window.document);
  const article = reader.parse();

  if (!article || !article.content) {
    throw new Error("Could not extract readable content from page");
  }

  const turndown = createTurndown();
  const markdown = turndown.turndown(article.content);

  const lines = [`# ${article.title || "Untitled"}`, `> Source: ${url}`, ""];

  if (article.byline) {
    lines.push(`*By ${article.byline}*`, "");
  }

  lines.push(markdown);

  return lines.join("\n");
}

/**
 * Determine whether to use Tavily Extract based on SEARCH_PROVIDER / API key presence.
 */
function useTavily() {
  const explicit = process.env.SEARCH_PROVIDER;
  if (explicit) return explicit.toLowerCase() === "tavily";
  return !!process.env.TAVILY_API_KEY && !process.env.QUERIT_API_KEY;
}

/**
 * Extract content using Tavily Extract API, falling back to jsdom pipeline on failure.
 */
async function tavilyExtract(url) {
  const { tavily } = await import("@tavily/core");
  const client = tavily({ apiKey: process.env.TAVILY_API_KEY });
  const response = await client.extract([url], { format: "markdown" });

  if (!response.results || response.results.length === 0) {
    throw new Error("Tavily Extract returned no results");
  }

  const result = response.results[0];
  return result.raw_content || "(no content extracted)";
}

/**
 * Top-level extraction dispatcher: tries Tavily if configured, falls back to jsdom.
 */
async function extractWithProvider(url) {
  const explicit = process.env.SEARCH_PROVIDER;
  if (explicit && explicit.toLowerCase() === "tavily" && !process.env.TAVILY_API_KEY) {
    console.error(
      "Warning: SEARCH_PROVIDER=tavily but TAVILY_API_KEY is not set; falling back to direct fetch"
    );
  }

  if (useTavily() && process.env.TAVILY_API_KEY) {
    try {
      return await tavilyExtract(url);
    } catch (err) {
      console.error(
        `Warning: Tavily Extract failed (${err.message}), falling back to direct fetch`
      );
    }
  }
  return extractContent(url);
}

async function main() {
  const url = process.argv[2];

  if (!url) {
    usage();
    process.exit(1);
  }

  // Basic URL validation
  try {
    new URL(url);
  } catch {
    console.error(`Error: Invalid URL: ${url}`);
    process.exit(1);
  }

  try {
    const markdown = await extractWithProvider(url);
    console.log(markdown);
  } catch (err) {
    console.error(`Error extracting content from ${url}: ${err.message}`);
    process.exit(1);
  }
}

main();
