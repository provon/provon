import { ConnectorCredentialBroker } from '../connectors/credentials.js';
import type { ProjectConnectorsStore } from '@provon/meta-store/connectors/types';

const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';

export interface GitHubRepositorySummary {
  owner: string;
  repo: string;
  fullName: string;
  cloneUrl: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitHubRepositoryServiceOptions {
  projectConnectorsStore: ProjectConnectorsStore;
  credentialSecretKey: string;
  fetch?: typeof fetch;
}

/**
 * Reads project-scoped GitHub integration state and repositories. OAuth setup is
 * owned by ProjectConnectorAuthorizationService so every connector uses one
 * authorization entrypoint.
 */
export class GitHubRepositoryService {
  private readonly store: ProjectConnectorsStore;
  private readonly credentials: ConnectorCredentialBroker;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GitHubRepositoryServiceOptions) {
    this.store = options.projectConnectorsStore;
    this.credentials = new ConnectorCredentialBroker(options);
    this.fetchImpl = options.fetch ?? fetch;
  }

  async isConnected(projectId: string): Promise<boolean> {
    return (await this.accessToken(projectId)) !== null;
  }

  async listRepositories(projectId: string): Promise<GitHubRepositorySummary[]> {
    const token = await this.accessToken(projectId);
    if (!token) throw new Error('GitHub is not connected for this project.');
    const response = await this.fetchImpl(
      `${GITHUB_API}/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member`,
      { headers: this.apiHeaders(token) },
    );
    if (!response.ok) throw new Error(`Could not list GitHub repositories (${response.status}).`);
    const repos = (await response.json()) as Array<{
      name: string;
      full_name: string;
      clone_url: string;
      default_branch: string;
      private: boolean;
      owner: { login: string };
    }>;
    return repos.map((repo) => ({
      owner: repo.owner.login,
      repo: repo.name,
      fullName: repo.full_name,
      cloneUrl: repo.clone_url,
      defaultBranch: repo.default_branch || 'main',
      private: repo.private,
    }));
  }

  private async accessToken(projectId: string): Promise<string | null> {
    const credential = await this.store.getCredential({
      projectId,
      kind: 'github',
    });
    if (!credential?.enabled || !credential.encryptedSecret) return null;
    return (await this.credentials.load(projectId, 'github')).token;
  }

  private apiHeaders(token: string): Record<string, string> {
    return {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'x-github-api-version': GITHUB_API_VERSION,
    };
  }
}
