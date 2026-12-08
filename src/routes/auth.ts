import { FastifyInstance } from "fastify";
import { executeQuery, getUserByEmail, createUser, DbUser, saveOtp, getOtp, deleteOtp } from "../db/postgres.js";
import { hashPassword, comparePassword } from "../db/crypto.js";
import { sendOtpEmail } from "../lib/email.js";
import { sendOtpSchema, registerSchema, loginSchema, forgotPasswordSchema, resetPasswordSchema } from "../schemas/index.js";

export default async function authRoutes(server: FastifyInstance) {

  // 0. Send OTP
  server.post<{ Body: { email?: string } }>("/auth/send-otp", { schema: sendOtpSchema }, async (request, reply) => {
    const { email } = request.body;
    if (!email) {
      reply.status(400);
      return { error: "Missing required field: email." };
    }

    try {
      const existingUser = await getUserByEmail(email);
      if (existingUser) {
        reply.status(409);
        return { error: "Email is already registered." };
      }

      // Generate 6-digit verification code
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes from now

      await saveOtp(email, otp, expiresAt);

      let sentRealEmail = false;
      try {
        sentRealEmail = await sendOtpEmail(email, otp);
      } catch (err) {
        console.warn("Could not send real email via SMTP, falling back to simulator:", err);
      }

      // Always log to console as a backup
      console.log(`\n========================================`);
      console.log(`[EMAIL SIMULATOR] Verification OTP for ${email}: ${otp}`);
      console.log(`Expires in 10 minutes.`);
      if (sentRealEmail) {
        console.log(`Status: Sent via SMTP!`);
      } else {
        console.log(`Status: Simulated logs only (SMTP not configured).`);
      }
      console.log(`========================================\n`);

      return {
        success: true,
        message: sentRealEmail
          ? "Verification code has been sent to your email address."
          : "Verification code has been generated. Check server console logs (or dev toast) for the code.",
        otp: !sentRealEmail ? otp : undefined
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to send verification code: ${err.message || err}` };
    }
  });

  // 1. Register
  server.post<{ Body: { name?: string; email?: string; password?: string; otp?: string } }>("/auth/register", { schema: registerSchema }, async (request, reply) => {
    const { name, email, password, otp } = request.body;
    if (!name || !email || !password || !otp) {
      reply.status(400);
      return { error: "Missing required fields: name, email, password, otp." };
    }
    if (password.length < 8) {
      reply.status(400);
      return { error: "Password must be at least 8 characters long." };
    }

    try {
      const existingUser = await getUserByEmail(email);
      if (existingUser) {
        reply.status(409);
        return { error: "Email is already registered." };
      }

      // Verify OTP
      const otpRecord = await getOtp(email);
      if (!otpRecord) {
        reply.status(400);
        return { error: "No verification code sent for this email. Please request a code first." };
      }

      if (otpRecord.otp !== otp) {
        reply.status(400);
        return { error: "Invalid verification code. Please check and try again." };
      }

      if (Date.now() > otpRecord.expiresAt) {
        await deleteOtp(email);
        reply.status(400);
        return { error: "Verification code has expired. Please request a new code." };
      }

      // Clean up OTP record on success
      await deleteOtp(email);

      const passwordHash = await hashPassword(password);
      const userId = "usr_" + Math.random().toString(36).substring(2, 11);
      const newUser: DbUser = {
        id: userId,
        name,
        email: email.toLowerCase(),
        passwordHash,
        createdAt: new Date().toISOString()
      };

      await createUser(newUser);

      const dbUserRows = await executeQuery("SELECT role FROM users WHERE id = ?", [userId]);
      const finalRole = dbUserRows[0]?.role || "user";
      newUser.role = finalRole;

      const token = server.jwt.sign({ id: userId, email: newUser.email, name: newUser.name, role: finalRole });
      return {
        success: true,
        token,
        user: { id: userId, email: newUser.email, name: newUser.name, role: finalRole }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Registration failed: ${err.message || err}` };
    }
  });

  // 2. Login
  server.post<{ Body: { email?: string; password?: string } }>("/auth/login", { schema: loginSchema }, async (request, reply) => {
    const { email, password } = request.body;
    if (!email || !password) {
      reply.status(400);
      return { error: "Missing email or password." };
    }

    try {
      const user = await getUserByEmail(email);
      if (!user) {
        reply.status(401);
        return { error: "Invalid email or password." };
      }

      if (!user.passwordHash) {
        reply.status(401);
        return { error: "This account is linked with GitHub. Please sign in using Continue with GitHub." };
      }

      const isMatch = await comparePassword(password, user.passwordHash);
      if (!isMatch) {
        reply.status(401);
        return { error: "Invalid email or password." };
      }

      const token = server.jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role });
      return {
        success: true,
        token,
        user: { id: user.id, email: user.email, name: user.name, role: user.role }
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Login failed: ${err.message || err}` };
    }
  });

  // 2.5 Forgot Password OTP request
  server.post<{ Body: { email: string } }>("/auth/forgot-password", { schema: forgotPasswordSchema }, async (request, reply) => {
    const { email } = request.body;

    try {
      const user = await getUserByEmail(email);
      if (!user) {
        reply.status(404);
        return { error: "No account found with this email address." };
      }

      if (!user.passwordHash) {
        reply.status(400);
        return { error: "This account is linked with GitHub. Please sign in using Continue with GitHub." };
      }

      // Generate 6-digit verification code
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes from now

      await saveOtp(email, otp, expiresAt);

      let sentRealEmail = false;
      try {
        sentRealEmail = await sendOtpEmail(email, otp);
      } catch (err) {
        console.warn("Could not send real email via SMTP, falling back to simulator:", err);
      }

      // Always log to console as a backup
      console.log(`\n========================================`);
      console.log(`[EMAIL SIMULATOR] Password Reset OTP for ${email}: ${otp}`);
      console.log(`Expires in 10 minutes.`);
      if (sentRealEmail) {
        console.log(`Status: Sent via SMTP!`);
      } else {
        console.log(`Status: Simulated logs only (SMTP not configured).`);
      }
      console.log(`========================================\n`);

      return {
        success: true,
        message: sentRealEmail
          ? "Verification code has been sent to your email address."
          : "Verification code has been generated. Check server console logs (or dev toast) for the code.",
        otp: !sentRealEmail ? otp : undefined
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Failed to send verification code: ${err.message || err}` };
    }
  });

  // 2.6 Reset Password verified by OTP
  server.post<{ Body: { email: string; otp: string; password?: string } }>("/auth/reset-password", { schema: resetPasswordSchema }, async (request, reply) => {
    const { email, otp, password } = request.body;

    if (!password) {
      reply.status(400);
      return { error: "Password must be at least 8 characters long." };
    }

    try {
      const user = await getUserByEmail(email);
      if (!user) {
        reply.status(404);
        return { error: "No account found with this email address." };
      }

      // Verify OTP
      const otpRecord = await getOtp(email);
      if (!otpRecord) {
        reply.status(400);
        return { error: "No verification code sent for this email. Please request a code first." };
      }

      if (otpRecord.otp !== otp) {
        reply.status(400);
        return { error: "Invalid verification code. Please check and try again." };
      }

      if (Date.now() > otpRecord.expiresAt) {
        await deleteOtp(email);
        reply.status(400);
        return { error: "Verification code has expired. Please request a new code." };
      }

      // Clean up OTP record on success
      await deleteOtp(email);

      const passwordHash = await hashPassword(password);
      await executeQuery("UPDATE users SET passwordHash = ? WHERE id = ?", [passwordHash, user.id]);

      return {
        success: true,
        message: "Password reset successful. You can now log in with your new password."
      };
    } catch (err: any) {
      server.log.error(err);
      reply.status(500);
      return { error: `Password reset failed: ${err.message || err}` };
    }
  });

  // 3. Current User Profile
  server.get("/auth/me", { onRequest: [server.authenticate] }, async (request) => {
    const userId = request.user.id;
    const rows = await executeQuery("SELECT id, name, email, role, createdAt FROM users WHERE id = ?", [userId]);
    const user = rows.length > 0 ? rows[0] : null;
    return { success: true, user };
  });

}
