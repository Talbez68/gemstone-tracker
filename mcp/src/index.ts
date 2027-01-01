/* Gemstone Tracker MCP server: a Cloudflare Worker that lets an AI assistant
   (Claude, Muse...) read and edit the Gemstone Tracker data.

   Sign-in is Google's: the assistant sends him to Google once, he picks the
   same Google account the app syncs with, and from then on the assistant
   reads and writes the same gemstones.json in his Drive that the app uses.
   Built on Cloudflare's remote-mcp-google-oauth template. */
import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { GoogleHandler } from "./google-handler";
import { Drive } from "./gemstones";
import { INSTRUCTIONS, registerTools } from "./tools";
import { refreshGoogleToken, type Props } from "./utils";

export type { Props };

/* A Google access token lasts an hour; the refresh token kept from sign-in renews it. */
async function driveForRequest(): Promise<Drive> {
	const props = getMcpAuthContext()?.props as Props | undefined;
	if (!props?.accessToken) throw new Error("Not signed in to Google. Reconnect the connector.");
	let token = props.accessToken;
	if (!props.expiresAt || Date.now() > props.expiresAt - 60_000) {
		if (!props.refreshToken) throw new Error("Google sign-in expired. Reconnect the connector.");
		token = await refreshGoogleToken(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, props.refreshToken);
	}
	return new Drive(token);
}

function createServer() {
	const server = new McpServer(
		{ name: "Gemstone Tracker", version: "1.0.0" },
		{ instructions: INSTRUCTIONS },
	);
	registerTools(server, driveForRequest);
	return server;
}

const mcpHandler = createMcpHandler(createServer);

export default new OAuthProvider<Env>({
	apiHandler: {
		fetch(request: Request, env: Env, ctx: ExecutionContext) {
			return mcpHandler(request, env, ctx);
		},
	},
	apiRoute: "/mcp",
	authorizeEndpoint: "/authorize",
	clientRegistrationEndpoint: "/register",
	defaultHandler: GoogleHandler as any,
	tokenEndpoint: "/token",
	// The URL MCP clients connect to. Every token is bound to it.
	resourceMetadata: { resource: env.MCP_RESOURCE },
});
