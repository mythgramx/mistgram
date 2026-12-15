import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { getConnectorViews } from "../../composio/catalog.ts";
import { readConnectorsStore } from "../../composio/store.ts";

export const schema = z.object({});

function oneLine(value: string, max = 160): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export const listAvailableConnectorsTool = defineTool({
  name: "list_available_application_connectors",
  description:
    "List all application connectors that are available to connect. Use this when discovering supported connectors or when you need the exact connector name before connecting an application.",
  schema,
  readOnly: true,
  async execute() {
    const store = await readConnectorsStore();
    if (!store.apiKey.trim()) {
      return fail(
        "Composio is not configured. Ask the user to add their Composio API key in Settings → Connectors, then call this tool again.",
      );
    }
    try {
      const { connectors, stale } = await getConnectorViews(store.apiKey);
      if (!connectors.length) {
        return ok(
          "No OAuth-compatible connectors were returned by Composio. Check the API key in Settings → Connectors and refresh the catalog.",
        );
      }
      const connected = connectors.filter((connector) => connector.connected);
      const lines = connectors.map((connector) => {
        const state = connector.connected
          ? "connected"
          : connector.status
            ? connector.status.toLowerCase()
            : "not connected";
        const categories = connector.categories
          .slice(0, 3)
          .map((category) => category.name)
          .join(", ");
        const description = connector.description ? ` — ${oneLine(connector.description)}` : "";
        const scheme = connector.authScheme ? ` · ${connector.authScheme}` : "";
        const needsAppCredentials =
          !connector.managedAuth && ["OAUTH2", "OAUTH1"].includes(String(connector.authScheme ?? "").toUpperCase());
        const credentialNote = needsAppCredentials ? " · app credentials required" : "";
        return `- ${connector.slug} — ${connector.name} [${state}] · tools: ${connector.toolsCount}${categories ? ` · ${categories}` : ""}${scheme}${credentialNote}${description}`;
      });
      return ok(
        [
          `Composio connectors (${connectors.length} OAuth-compatible, ${connected.length} connected)${stale ? " — showing cached catalog" : ""}:`,
          "",
          ...lines,
          "",
          "Connect one with connect_applications_connectors and pass its slug as connector_name.",
        ].join("\n"),
      );
    } catch (err) {
      return fail(`Could not list Composio connectors: ${(err as Error).message}`);
    }
  },
});
