import {
  getRazorpayCredentials,
  PaymentApiError,
  paymentResponse,
  razorpayRequest,
  sendApiError,
  verifyCheckoutToken,
  verifyRazorpaySignature
} from "../../lib/payments.js";

export default async function handler(request, response) {
  if (request.method !== "POST") {
    response.setHeader("Allow", "POST");
    return response.status(405).json({ error: "Method not allowed." });
  }

  try {
    const { orderId, paymentId, signature, checkoutToken } = request.body || {};
    const credentials = getRazorpayCredentials();
    const claims = verifyCheckoutToken(checkoutToken, credentials.keySecret);
    if (typeof orderId !== "string" || orderId !== claims.orderId ||
        typeof paymentId !== "string" || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
        !verifyRazorpaySignature(orderId, paymentId, signature, credentials.keySecret)) {
      throw new PaymentApiError(400, "Payment verification failed. Your bag has not been cleared.");
    }

    const payment = await razorpayRequest(`/payments/${encodeURIComponent(paymentId)}`, credentials);
    if (payment.order_id !== claims.orderId || payment.amount !== claims.amount || payment.currency !== "INR") {
      throw new PaymentApiError(400, "Payment details do not match this order.");
    }
    if (payment.status === "captured") return response.status(200).json(paymentResponse(claims, "paid"));
    if (payment.status === "failed") return response.status(200).json(paymentResponse(claims, "failed"));
    return response.status(200).json(paymentResponse(claims, "pending"));
  } catch (error) {
    return sendApiError(response, error);
  }
}
