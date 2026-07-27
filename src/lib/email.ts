import nodemailer from "nodemailer";

// Retrieve config from env
const smtpHost = process.env.SMTP_HOST;
const smtpPort = parseInt(process.env.SMTP_PORT || "587", 10);
const smtpUser = process.env.SMTP_USER;
const smtpPass = process.env.SMTP_PASS;
const smtpFrom = process.env.SMTP_FROM || "YCode <no-reply@ycode.dev>";

let transporter: nodemailer.Transporter | null = null;

// Initialize the transporter if configurations are provided
if (smtpHost && smtpUser && smtpPass) {
  transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465, // true for 465, false for other ports
    auth: {
      user: smtpUser,
      pass: smtpPass,
    },
  });
  console.log(`[SMTP] Mailer initialized with host: ${smtpHost}`);
} else {
  console.log(`[SMTP] No SMTP config found. Falling back to log simulator.`);
}

/**
 * Sends a registration OTP to the user's email.
 */
export async function sendOtpEmail(to: string, otp: string): Promise<boolean> {
  if (!transporter) {
    // Return false to indicate that it fell back to logging
    return false;
  }

  const mailOptions = {
    from: smtpFrom,
    to,
    subject: `${otp} is your YCode Verification Code`,
    text: `Welcome to YCode!\n\nUse the following 6-digit verification code to complete your registration:\n\n${otp}\n\nThis code will expire in 10 minutes. If you did not request this code, please ignore this email.\n\nBest,\nYCode Labs`,
    html: `
      <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 40px 20px; color: #1f2937;">
        <div style="text-align: center; margin-bottom: 30px;">
          <div style="display: inline-block; padding: 12px; background: linear-gradient(135deg, #6366f1, #d946ef); border-radius: 12px; color: #fff; font-weight: bold; font-size: 20px; line-height: 1;">
            Y
          </div>
          <h2 style="margin-top: 10px; margin-bottom: 0; font-size: 24px; font-weight: 700; color: #111827;">YCode</h2>
        </div>
        <div style="background-color: #f9fafb; border: 1px solid #e5e7eb; border-radius: 16px; padding: 30px; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.05);">
          <h3 style="margin-top: 0; margin-bottom: 10px; font-size: 18px; font-weight: 600; color: #111827;">Verify your email</h3>
          <p style="margin-top: 0; margin-bottom: 25px; font-size: 14px; color: #6b7280; line-height: 1.5;">Use the verification code below to finalize your sign up. The code is active for 10 minutes.</p>
          <div style="display: inline-block; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 32px; font-weight: 700; letter-spacing: 0.15em; color: #4f46e5; background-color: #e0e7ff; padding: 12px 24px; border-radius: 10px; margin-bottom: 25px;">
            ${otp}
          </div>
          <p style="margin-top: 0; margin-bottom: 0; font-size: 12px; color: #9ca3af;">If you didn't request this code, you can safely ignore this email.</p>
        </div>
        <div style="text-align: center; margin-top: 30px; font-size: 12px; color: #9ca3af;">
          © ${new Date().getFullYear()} YCode Labs. All rights reserved.
        </div>
      </div>
    `,
  };

  try {
    await transporter.sendMail(mailOptions);
    console.log(`[SMTP] Verification email sent successfully to ${to}`);
    return true;
  } catch (error) {
    console.error(`[SMTP] Error sending email to ${to}:`, error);
    throw error;
  }
}
