import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { PAYMENT_CATALOG } from "./payment-catalog.js";

const catalogById = new Map(PAYMENT_CATALOG.map((product) => [product.id, product]));
const CHECKOUT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export class PaymentApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function calculateCheckout(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    throw new PaymentApiError(400, "Your bag is empty or contains too many items.");
  }

  const pricedItems = items.map((item) => {
    const id = Number(item?.id);
    const qty = Number(item?.qty);
    const size = typeof item?.size === "string" ? item.size.trim() : "";
    const product = catalogById.get(id);

    if (!product || !Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      throw new PaymentApiError(400, "Your bag contains an invalid product or quantity.");
    }
    if (!/^[A-Za-z0-9 -]{1,12}$/.test(size)) {
      throw new PaymentApiError(400, "A product size is invalid.");
    }

    return { id, title: product.title, qty, price: product.price, size };
  });

  const subtotal = pricedItems.reduce((sum, item) => sum + item.price * item.qty, 0);
  if (!Number.isSafeInteger(subtotal) || subtotal > 1000000) {
    throw new PaymentApiError(400, "The order total is outside the allowed range.");
  }

  const shipping = subtotal > 0 && subtotal <= 999 ? 50 : 0;
  const total = subtotal + shipping;
  return { items: pricedItems, subtotal, shipping, total, amount: total * 100 };
}

export function createCheckoutToken(claims, secret, now = Date.now()) {
  const payload = {
    ...claims,
    issuedAt: now,
    expiresAt: now + CHECKOUT_TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

export function verifyCheckoutToken(token, secret, now = Date.now()) {
  if (typeof token !== "string" || token.length > 12000) {
    throw new PaymentApiError(401, "Checkout session is invalid or expired. Please try again.");
  }

  const [encoded, suppliedSignature, extra] = token.split(".");
  if (!encoded || !suppliedSignature || extra !== undefined) {
    throw new PaymentApiError(401, "Checkout session is invalid or expired. Please try again.");
  }

  const expectedSignature = createHmac("sha256", secret).update(encoded).digest();
  let actualSignature;
  try {
    actualSignature = Buffer.from(suppliedSignature, "base64url");
  } catch {
    throw new PaymentApiError(401, "Checkout session is invalid or expired. Please try again.");
  }
  if (actualSignature.length !== expectedSignature.length || !timingSafeEqual(actualSignature, expectedSignature)) {
    throw new PaymentApiError(401, "Checkout session is invalid or expired. Please try again.");
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new PaymentApiError(401, "Checkout session is invalid or expired. Please try again.");
  }
  if (!claims || typeof claims !== "object" || !Number.isFinite(claims.expiresAt) || claims.expiresAt <= now) {
    throw new PaymentApiError(401, "Checkout session is invalid or expired. Please try again.");
  }

  return claims;
}

export function verifyRazorpaySignature(orderId, paymentId, signature, secret) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest();
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function getRazorpayCredentials() {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !keySecret) {
    throw new PaymentApiError(503, "Online payment is not configured. Please use Cash on Delivery or contact support.");
  }
  return { keyId, keySecret };
}

export async function razorpayRequest(path, credentials, options = {}) {
  let response;
  try {
    response = await fetch(`https://api.razorpay.com/v1${path}`, {
      method: options.method || "GET",
      headers: {
        Authorization: `Basic ${Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString("base64")}`,
        ...(options.body ? { "Content-Type": "application/json" } : {})
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {})
    });
  } catch {
    throw new PaymentApiError(502, "Could not reach the payment provider. Please try again.");
  }

  const raw = await response.text();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new PaymentApiError(502, "The payment provider returned an invalid response. Please try again.");
  }

  if (!response.ok) {
    const providerMessage = payload?.error?.description;
    throw new PaymentApiError(502, typeof providerMessage === "string"
      ? providerMessage.slice(0, 180)
      : "The payment provider could not process this request.");
  }
  return payload;
}

export function createPublicOrderId() {
  return `ARP-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
}

export function sendApiError(response, error) {
  if (error instanceof PaymentApiError) {
    return response.status(error.status).json({ error: error.message });
  }
  console.error("Unhandled payment API error:", error);
  return response.status(500).json({ error: "Payment service error. Please try again." });
}

export function paymentResponse(claims, status) {
  return {
    status,
    publicOrderId: claims.publicOrderId,
    total: claims.total,
    items: claims.items
  };
}
