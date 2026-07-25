import * as crypto from "crypto";

/**
 * Hashes a password using scrypt with a random salt.
 */
export function hashPassword(password: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString("hex");
    
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`${salt}.${derivedKey.toString("hex")}`);
    });
  });
}

/**
 * Compares a plaintext password with a stored hash.
 */
export function comparePassword(password: string, storedHash: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const parts = storedHash.split(".");
    if (parts.length !== 2) {
      return resolve(false);
    }
    const [salt, hash] = parts;
    
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err);
      const keyBuffer = Buffer.from(derivedKey.toString("hex"), "hex");
      const hashBuffer = Buffer.from(hash, "hex");
      
      if (keyBuffer.length !== hashBuffer.length) {
        return resolve(false);
      }
      resolve(crypto.timingSafeEqual(keyBuffer, hashBuffer));
    });
  });
}
