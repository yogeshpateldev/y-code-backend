import { FastifyInstance } from "fastify";
import { executeQuery, getUserByEmail, getUserByGithubId, createUser, DbUser } from "../db/postgres.js";

export default async function githubRoutes(server: FastifyInstance) {

  // 4. GitHub OAuth Initiation Route
  server.get("/auth/github", async (request, reply) => {
    const { action, token } = request.query as { action?: string; token?: string };
    let state = action === "register" ? "register" : action === "link_repo" ? "link_repo" : "login";
    const scope = action === "link_repo" ? "read:user,user:email,repo" : "read:user,user:email";

    if (action === "link_repo" && token) {
      try {
        const decoded = server.jwt.verify(token) as { id: string };
        if (decoded && decoded.id) {
          state = `link_repo:${decoded.id}`;
        }
      } catch (err) {
        server.log.warn({ err }, "Invalid JWT token passed to /auth/github during link_repo");
      }
    }

    const clientId = process.env.GITHUB_CLIENT_ID;
    const callbackUrl = process.env.GITHUB_CALLBACK_URL || "http://localhost:3000/auth/github/callback";

    if (!clientId || !process.env.GITHUB_CLIENT_SECRET) {
      reply.status(400);
      return {
        error: "GitHub OAuth is not configured on this server. Please set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in the backend .env file."
      };
    }

    const githubAuthUrl = `https://github.com/login/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(callbackUrl)}&scope=${scope}&state=${state}`;
    reply.redirect(githubAuthUrl);
  });

  // 5. GitHub OAuth Callback Route
  server.get("/auth/github/callback", async (request, reply) => {
    const { code, state, error: queryError, error_description } = request.query as { code?: string; state?: string; error?: string; error_description?: string };
    const frontendUrl = process.env.FRONTEND_URL || "http://localhost:5173";

    const stateStr = state || "login";
    const isLinkAction = stateStr.startsWith("link_repo");

    if (queryError || !code) {
      const errorMsg = error_description || queryError || "Authorization cancelled or failed.";
      let redirectUrl = `${frontendUrl}/auth/callback?error=${encodeURIComponent(errorMsg)}`;
      if (isLinkAction) {
        redirectUrl += "&action=link_repo";
      }
      reply.redirect(redirectUrl);
      return;
    }

    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      reply.status(500);
      return { error: "GitHub OAuth credentials are not configured on the server." };
    }

    try {
      // 1. Exchange authorization code for access token
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
        }),
      });

      const tokenData = await tokenResponse.json() as { access_token?: string; error?: string; error_description?: string };
      if (!tokenData.access_token) {
        reply.status(400);
        return { error: tokenData.error_description || tokenData.error || "Failed to exchange authorization code for access token." };
      }

      const accessToken = tokenData.access_token;

      // 2. Fetch user profile from GitHub
      const userResponse = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": "YCode-App",
        },
      });

      if (!userResponse.ok) {
        reply.status(userResponse.status);
        return { error: "Failed to retrieve user profile from GitHub." };
      }

      const githubUser = await userResponse.json() as { id: number; name?: string; login: string; email?: string | null };

      // 3. Retrieve primary email if profile email is private or null
      let email = githubUser.email;
      if (!email) {
        const emailsResponse = await fetch("https://api.github.com/user/emails", {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "User-Agent": "YCode-App",
          },
        });

        if (emailsResponse.ok) {
          const emails = await emailsResponse.json() as Array<{ email: string; primary: boolean; verified: boolean }>;
          const primaryEmailObj = emails.find(e => e.primary) || emails[0];
          if (primaryEmailObj) {
            email = primaryEmailObj.email;
          }
        }
      }

      if (!email) {
        reply.status(400);
        return { error: "Could not retrieve email address from GitHub account. Please ensure a primary email is configured on GitHub." };
      }

      const name = githubUser.name || githubUser.login;
      const githubId = String(githubUser.id);

      // 4. Find, link or create the user in local database
      const stateStr = state || "login";
      const isLinkAction = stateStr.startsWith("link_repo");
      const linkingUserId = isLinkAction ? stateStr.split(":")[1] : null;

      let user = null;
      let linkedJustNow = false;

      if (isLinkAction && linkingUserId) {
        // Find the existing active user in YCode
        const userRows = await executeQuery("SELECT * FROM users WHERE id = ?", [linkingUserId]);
        if (userRows.length > 0) {
          user = userRows[0] as DbUser;
          // Update their GitHub info and access token directly
          await executeQuery("UPDATE users SET githubId = ?, githubAccessToken = ? WHERE id = ?", [githubId, accessToken, linkingUserId]);
          user.githubId = githubId;
          user.githubAccessToken = accessToken;
          linkedJustNow = true;
        }
      }

      if (!user) {
        user = await getUserByGithubId(githubId);
        if (!user) {
          user = await getUserByEmail(email);
          if (user) {
            // Link githubId and githubAccessToken to existing email account
            await executeQuery("UPDATE users SET githubId = ?, githubAccessToken = ? WHERE id = ?", [githubId, accessToken, user.id]);
            user.githubId = githubId;
            user.githubAccessToken = accessToken;
            linkedJustNow = true;
          }
        } else {
          // User already exists via githubId, refresh githubAccessToken
          await executeQuery("UPDATE users SET githubAccessToken = ? WHERE id = ?", [accessToken, user.id]);
          user.githubAccessToken = accessToken;
        }
      }

      if (user) {
        // User already exists
        if (state === "register" && !linkedJustNow) {
          const redirectUrl = `${frontendUrl}/auth/callback?error=${encodeURIComponent("An account with this email/GitHub profile already exists. Please sign in instead.")}`;
          reply.redirect(redirectUrl);
          return;
        }
      } else {
        // User doesn't exist
        if (state === "register") {
          // Register new user
          const userId = `usr_${Math.random().toString(36).substring(2, 15)}`;
          const newUser: DbUser = {
            id: userId,
            name,
            email,
            passwordHash: undefined,
            githubId,
            githubAccessToken: accessToken,
            createdAt: new Date().toISOString(),
          };
          await createUser(newUser);
          user = newUser;
        } else {
          // Trying to log in but account doesn't exist
          const redirectUrl = `${frontendUrl}/auth/callback?error=${encodeURIComponent("No YCode account found. Please register/sign up first.")}`;
          reply.redirect(redirectUrl);
          return;
        }
      }

      const dbUserRows = await executeQuery("SELECT role FROM users WHERE id = ?", [user.id]);
      const finalRole = dbUserRows[0]?.role || "user";

      // 5. Sign JWT token
      const token = server.jwt.sign({ id: user.id, email: user.email, name: user.name, role: finalRole });

      // 6. Redirect to frontend with query parameters
      let redirectUrl = `${frontendUrl}/auth/callback?token=${token}&id=${user.id}&name=${encodeURIComponent(user.name)}&email=${encodeURIComponent(user.email)}&role=${finalRole}`;
      if (isLinkAction) {
        redirectUrl += "&action=link_repo";
      } else if (stateStr === "register") {
        redirectUrl += "&action=register";
      }
      reply.redirect(redirectUrl);
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `GitHub authentication failed: ${err.message || err}` };
    }
  });

  // 6. Get GitHub Repositories for authenticated user
  server.get("/auth/github/repos", { onRequest: [server.authenticate] }, async (request: any, reply) => {
    try {
      const userId = request.user.id;

      // Fetch user's githubAccessToken from database
      const userRows = await executeQuery("SELECT githubAccessToken FROM users WHERE id = ?", [userId]);
      const githubAccessToken = userRows.length > 0 ? userRows[0].githubAccessToken : null;

      if (!githubAccessToken) {
        reply.status(400);
        return { success: false, error: "Your GitHub account is not connected. Please sign in or link your account using Continue with GitHub." };
      }

      // Call GitHub API to list repos
      const reposResponse = await fetch("https://api.github.com/user/repos?per_page=100&sort=updated", {
        headers: {
          Authorization: `Bearer ${githubAccessToken}`,
          "User-Agent": "YCode-App",
        },
      });

      if (!reposResponse.ok) {
        if (reposResponse.status === 401) {
          reply.status(401);
          return { success: false, error: "GitHub access token has expired or was revoked. Please log in with GitHub again to reconnect." };
        }
        reply.status(reposResponse.status);
        return { success: false, error: `Failed to retrieve repositories from GitHub API: ${reposResponse.statusText}` };
      }

      const reposData = await reposResponse.json() as Array<{
        id: number;
        name: string;
        full_name: string;
        description: string | null;
        html_url: string;
        private: boolean;
        stargazers_count: number;
        language: string | null;
      }>;

      const repositories = reposData.map(r => ({
        id: String(r.id),
        name: r.name,
        fullName: r.full_name,
        description: r.description || "",
        htmlUrl: r.html_url,
        private: r.private,
        stars: r.stargazers_count,
        language: r.language || "Unknown",
      }));

      return { success: true, repositories };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { success: false, error: `Failed to fetch GitHub repositories: ${err.message || err}` };
    }
  });

}
