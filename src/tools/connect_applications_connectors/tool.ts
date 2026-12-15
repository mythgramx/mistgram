import { z } from "zod";
import { defineTool, fail, ok } from "../types.ts";
import { findConnector } from "../../composio/catalog.ts";
import { AuthCredentialsRequiredError } from "../../composio/client.ts";
import { startConnectorConnection, waitForConnection } from "../../composio/connect.ts";
import { readConnectorsStore } from "../../composio/store.ts";

const TIMEOUT_MS = 3 * 60 * 1000;

export const schema = z.object({
  connector_name: z
    .string()
    .min(1)
    .describe("The exact connector name returned by list_available_application_connectors."),
});

export const connectApplicationsConnectorsTool = defineTool({
  name: "connect_applications_connectors",
  description:
    "Request the user to connect an application connector. First use list_available_application_connectors if the exact connector name is not known. The user must complete the connection flow.",
  schema,
  async execute(args, ctx) {
    const store = await readConnectorsStore();
    if (!store.apiKey.trim()) {
      return fail(
        "Composio is not configured. Ask the user to add their Composio API key in Settings → Connectors, then try again.",
      );
    }

    let toolkit;
    try {
      toolkit = await findConnector(store.apiKey, args.connector_name);
    } catch (err) {
      return fail(`Could not load the Composio connector catalog: ${(err as Error).message}`);
    }
    if (!toolkit) {
      return fail(
        `No OAuth-compatible connector matches “${args.connector_name}”. Call list_available_application_connectors to get an exact connector name.`,
      );
    }

    const existing = store.connectors[toolkit.slug];
    if (existing?.status === "ACTIVE" && existing.connectedAccountId) {
      return ok(
        `status=connected\n${toolkit.name} (${toolkit.slug}) is already connected. Its native tools are available to the agent.`,
      );
    }

    let link;
    try {
      link = await startConnectorConnection(toolkit);
    } catch (err) {
      if (err instanceof AuthCredentialsRequiredError) {
        ctx.emit?.({
          type: "connector_connect",
          toolCallId: ctx.toolCallId ?? "",
          connector: {
            slug: toolkit.slug,
            name: toolkit.name,
            logo: toolkit.logo,
            appUrl: toolkit.appUrl,
          },
          url: null,
          status: "needs_auth",
          message: "This connector needs your own OAuth app credentials.",
        });
        return fail(
          `status=needs_auth
${toolkit.name} (${toolkit.slug}) needs your own OAuth app credentials before it can connect. ` +
            `Open Connectors, choose ${toolkit.name}, and add the requested fields. After saving, call connect_applications_connectors again.`,
        );
      }
      return fail(`Could not start the connection for ${toolkit.name}: ${(err as Error).message}`);
    }

    const connector = {
      slug: toolkit.slug,
      name: toolkit.name,
      logo: toolkit.logo,
      appUrl: toolkit.appUrl,
    };

    ctx.emit?.({
      type: "connector_connect",
      toolCallId: ctx.toolCallId ?? "",
      connector,
      url: link.url,
      status: "pending",
      connectedAccountId: link.connectedAccountId,
    });

    let result;
    try {
      result = await waitForConnection(toolkit.slug, link.connectedAccountId, {
        timeoutMs: TIMEOUT_MS,
        signal: ctx.signal,
      });
    } catch (err) {
      ctx.emit?.({
        type: "connector_connect",
        toolCallId: ctx.toolCallId ?? "",
        connector,
        url: link.url,
        status: "failed",
        connectedAccountId: link.connectedAccountId,
        message: (err as Error).message,
      });
      return fail(`Could not verify the ${toolkit.name} connection: ${(err as Error).message}`);
    }

    if (result.connected) {
      ctx.emit?.({
        type: "connector_connect",
        toolCallId: ctx.toolCallId ?? "",
        connector,
        url: link.url,
        status: "connected",
        connectedAccountId: result.connectedAccountId,
      });
      return ok(
        `status=connected\n${toolkit.name} (${toolkit.slug}) is connected. Its native tools are now available to the agent.`,
      );
    }

    if (ctx.signal.aborted) {
      ctx.emit?.({
        type: "connector_connect",
        toolCallId: ctx.toolCallId ?? "",
        connector,
        url: link.url,
        status: "failed",
        connectedAccountId: link.connectedAccountId,
        message: "Connection cancelled.",
      });
      return fail("The connection request was cancelled.");
    }

    ctx.emit?.({
      type: "connector_connect",
      toolCallId: ctx.toolCallId ?? "",
      connector,
      url: link.url,
      status: result.status === "FAILED" ? "failed" : "timeout",
      connectedAccountId: link.connectedAccountId,
      message: result.status === "FAILED" ? "Composio reported that the connection failed." : undefined,
    });
    return ok(
      `status=timeout\nThe user did not finish connecting ${toolkit.name} (${toolkit.slug}) within 3 minutes. The connection link is still available in the chat; ask the user to connect it, then call connect_applications_connectors again to verify.`,
    );
  },
});
