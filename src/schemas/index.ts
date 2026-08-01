// All JSON validation schemas for Fastify route validation

export const sendOtpSchema = {
  body: {
    type: "object",
    required: ["email"],
    properties: {
      email: { type: "string", minLength: 1 }
    }
  }
};

export const registerSchema = {
  body: {
    type: "object",
    required: ["name", "email", "password", "otp"],
    properties: {
      name: { type: "string", minLength: 1 },
      email: { type: "string", minLength: 1 },
      password: { type: "string", minLength: 8 },
      otp: { type: "string", minLength: 6, maxLength: 6 }
    }
  }
};

export const loginSchema = {
  body: {
    type: "object",
    required: ["email", "password"],
    properties: {
      email: { type: "string", minLength: 1 },
      password: { type: "string", minLength: 1 }
    }
  }
};

export const forgotPasswordSchema = {
  body: {
    type: "object",
    required: ["email"],
    properties: {
      email: { type: "string", minLength: 1 }
    }
  }
};

export const resetPasswordSchema = {
  body: {
    type: "object",
    required: ["email", "otp", "password"],
    properties: {
      email: { type: "string", minLength: 1 },
      otp: { type: "string", minLength: 6, maxLength: 6 },
      password: { type: "string", minLength: 8 }
    }
  }
};

export const createConversationSchema = {
  body: {
    type: "object",
    required: ["title", "repoId"],
    properties: {
      title: { type: "string", minLength: 1 },
      repoId: { type: "string", minLength: 1 }
    }
  }
};

export const createMessageSchema = {
  body: {
    type: "object",
    required: ["query"],
    properties: {
      query: { type: "string", minLength: 1 }
    }
  }
};

export const indexRepoSchema = {
  body: {
    type: "object",
    required: ["path"],
    properties: {
      path: { type: "string", minLength: 1 }
    }
  }
};

export const searchSchema = {
  querystring: {
    type: "object",
    required: ["q"],
    properties: {
      q: { type: "string", minLength: 1 },
      repoId: { type: "string" }
    }
  }
};

export const querySchema = {
  body: {
    type: "object",
    required: ["query", "repoId"],
    properties: {
      query: { type: "string", minLength: 1 },
      repoId: { type: "string", minLength: 1 }
    }
  }
};

export const fileSchema = {
  querystring: {
    type: "object",
    required: ["path"],
    properties: {
      path: { type: "string", minLength: 1 },
      start: { type: "string" },
      end: { type: "string" }
    }
  }
};

export const saveSettingsSchema = {
  body: {
    type: "object",
    properties: {
      llmProvider: { type: "string" },
      geminiModel: { type: "string" },
      groqModel: { type: "string" },
      geminiKey: { type: "string" },
      groqKey: { type: "string" },
      voyageKey: { type: "string" },
      openaiKey: { type: "string" }
    }
  }
};
