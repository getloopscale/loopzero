---
'loopzero-agents': minor
---

`loopzero-agents/tools` re-exports the Firecrawl tools from `loopzero-sdk-tools` 0.9.0: `createFirecrawlScrapeTool` reads one page as markdown with its JavaScript rendered, `createFirecrawlCrawlTool` crawls a site with a page limit of 25 by default and never more than 100, and `createFirecrawlWebSearchAdapter` searches the web. `resolveWebSearchAdapter` now picks Firecrawl with `LOOPZERO_SEARCH=firecrawl`, or with `FIRECRAWL_API_KEY` when no other provider is configured. The minimum `loopzero-sdk-tools` is now 0.9.0.
