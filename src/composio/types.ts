export interface ComposioToolkit {
  slug: string;
  name: string;
  description: string;
  logo: string | null;
  appUrl: string | null;
  categories: { id: string; name: string }[];
  toolsCount: number;
  authSchemes: string[];
  managedAuthSchemes: string[];
}

export interface AuthField {
  name: string;
  label: string;
  type: string;
  required: boolean;
  description: string;
  default: string | null;
  secret: boolean;
}

export interface ToolkitAuthInfo {
  slug: string;
  managed: boolean;
  authScheme: string | null;
  fields: AuthField[];
  hintUrl: string | null;
}

export interface ComposioConnectedAccount {
  id: string;
  toolkitSlug: string;
  status: string;
  userId: string | null;
  alias: string | null;
  createdAt: string | null;
}

export interface ComposioTool {
  slug: string;
  name: string;
  description: string;
  toolkitSlug: string;
  inputParameters: Record<string, unknown>;
}

export interface ConnectorConfig {
  allowSubAgents: boolean;
  enabled: boolean;
  connectedAccountId: string | null;
  status: string | null;
  connectedAt: number | null;
  alias: string | null;
}

export interface ConnectorsStore {
  version: number;
  apiKey: string;
  userId: string;
  subAgentAccess: boolean;
  connectors: Record<string, ConnectorConfig>;
  updatedAt: number;
}

export interface ConnectorView extends ComposioToolkit {
  managedAuth: boolean;
  authScheme: string | null;
  connected: boolean;
  connectedAccountId: string | null;
  status: string | null;
  allowSubAgents: boolean;
  enabled: boolean;
}

export interface ConnectorEventInfo {
  slug: string;
  name: string;
  logo: string | null;
  appUrl: string | null;
}
