import {
  calculateCheckout,
  createCheckoutToken,
  createPublicOrderId,
  getRazorpayCredentials,
  PaymentApiError,
  razorpayRequest,
  sendApiError
} from "../../lib/payments.js";

export default async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed." });
  }

  try {
    const { items, shipping } = request.body || {};
    if (!shipping || typeof shipping !== "object") {
      throw new PaymentApiError(400, "Shipping details are required.");
    }
    const requiredShippingFields = ["name", "phone", "street", "city", "state", "pincode"];
    for (const field of requiredShippingFields) {
      if (typeof shipping[field] !== "string" || !shipping[field].trim() || shipping[field].trim().length > 160) {
        throw new PaymentApiError(400, "Please provide valid shipping details.");
      }
    }
    if (!/^[+\d() -]{8,20}$/.test(shipping.phone.trim()) || !/^\d{6}$/.test(shipping.pincode.trim())) {
      throw new PaymentApiError(400, "Please provide a valid phone number and 6-digit pincode.");
    }

    const checkout = calculateCheckout(items);
    const credentials = getRazorpayCredentials();
    const receipt = `av_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const providerOrder = await razorpayRequest("/orders", credentials, {
      method: "POST",
      body: {
        amount: checkout.amount,
        currency: "INR",
        receipt
      }
    });
    if (typeof providerOrder.id !== "string" || providerOrder.amount !== checkout.amount || providerOrder.currency !== "INR") {
      throw new PaymentApiError(502, "The payment provider returned an invalid order.");
    }

    const publicOrderId = createPublicOrderId();
    const checkoutToken = createCheckoutToken({
      orderId: providerOrder.id,
      publicOrderId,
      amount: checkout.amount,
      total: checkout.total,
      items: checkout.items
    }, credentials.keySecret);

    return response.status(201).json({
      orderId: providerOrder.id,
      publicOrderId,
      amount: providerOrder.amount,
      currency: providerOrder.currency,
      keyId: credentials.keyId,
      checkoutToken,
      total: checkout.total,
      items: checkout.items
    });
  } catch (error) {
    return sendApiError(response, error);
  }
}
