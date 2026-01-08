import { google } from "googleapis";
import { Credentials } from "google-auth-library";
import { Platform } from "obsidian";

export interface OAuthCredentials {
    clientId: string;
    clientSecret: string;
}

const SCOPES = [
    "https://www.googleapis.com/auth/calendar.readonly",
    "https://www.googleapis.com/auth/tasks.readonly",
];

// Redirect URI for Obsidian protocol handler (works on all platforms)
const PROTOCOL_REDIRECT_URI = "obsidian://google-calendar-importer";

export class OAuthHandler {
    private pendingAuth: {
        resolve: (tokens: Credentials) => void;
        reject: (error: Error) => void;
        state: string;
        credentials: OAuthCredentials;
    } | null = null;

    /**
     * Generate the OAuth authorization URL
     */
    generateAuthUrl(credentials: OAuthCredentials): { url: string; state: string } {
        const state = this.generateState();

        const auth = new google.auth.OAuth2(
            credentials.clientId,
            credentials.clientSecret,
            PROTOCOL_REDIRECT_URI
        );

        const url = auth.generateAuthUrl({
            access_type: "offline",
            scope: SCOPES,
            state: state,
            prompt: "consent",
        });

        return { url, state };
    }

    /**
     * Start the OAuth flow - opens browser and returns promise that resolves when callback received
     */
    async startOAuthFlow(credentials: OAuthCredentials): Promise<Credentials> {
        return new Promise((resolve, reject) => {
            const { url, state } = this.generateAuthUrl(credentials);

            this.pendingAuth = {
                resolve,
                reject,
                state,
                credentials,
            };

            // Open the auth URL in the default browser
            window.open(url, "_blank");

            // Set timeout for auth flow (5 minutes)
            setTimeout(() => {
                if (this.pendingAuth?.state === state) {
                    this.pendingAuth = null;
                    reject(new Error("OAuth flow timed out"));
                }
            }, 5 * 60 * 1000);
        });
    }

    /**
     * Handle the OAuth callback from the obsidian:// protocol handler
     */
    async handleCallback(params: Record<string, string>): Promise<Credentials | null> {
        if (!this.pendingAuth) {
            console.error("No pending OAuth flow");
            return null;
        }

        const { resolve, reject, state, credentials } = this.pendingAuth;

        // Validate state to prevent CSRF
        if (params.state !== state) {
            this.pendingAuth = null;
            reject(new Error("Invalid state parameter - possible CSRF attack"));
            return null;
        }

        if (params.error) {
            this.pendingAuth = null;
            reject(new Error(`OAuth error: ${params.error}`));
            return null;
        }

        if (!params.code) {
            this.pendingAuth = null;
            reject(new Error("No authorization code received"));
            return null;
        }

        try {
            const tokens = await this.exchangeCodeForTokens(params.code, credentials);
            this.pendingAuth = null;
            resolve(tokens);
            return tokens;
        } catch (error) {
            this.pendingAuth = null;
            reject(error instanceof Error ? error : new Error(String(error)));
            return null;
        }
    }

    /**
     * Exchange authorization code for access and refresh tokens
     */
    private async exchangeCodeForTokens(
        code: string,
        credentials: OAuthCredentials
    ): Promise<Credentials> {
        const auth = new google.auth.OAuth2(
            credentials.clientId,
            credentials.clientSecret,
            PROTOCOL_REDIRECT_URI
        );
        const { tokens } = await auth.getToken(code);
        return tokens;
    }

    /**
     * Generate a random state parameter for CSRF protection
     */
    private generateState(): string {
        const array = new Uint8Array(16);
        crypto.getRandomValues(array);
        return Array.from(array, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }

    /**
     * Check if there's a pending auth flow
     */
    hasPendingAuth(): boolean {
        return this.pendingAuth !== null;
    }

    /**
     * Cancel any pending auth flow
     */
    cleanup(): void {
        if (this.pendingAuth) {
            this.pendingAuth.reject(new Error("OAuth flow cancelled"));
            this.pendingAuth = null;
        }
    }
}
