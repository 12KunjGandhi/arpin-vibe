import {
  getRazorpayCredentials,
  PaymentApiError,
  paymentResponse,
  razorpayRequest,
  sendApiError,
  verifyCheckoutToken
} from "../../../../lib/payments.js";

export default async function handler(request, response) {
  if (request.method !== "GET") {
    response.setHeader("Allow", "GET");
    return response.status(405).json({ error: "Method not allowed." });
  }

  try {
    const orderId = request.query?.orderId;
    const checkoutToken = request.headers["x-checkout-token"];
    const credentials = getRazorpayCredentials();
    const claims = verifyCheckoutToken(checkoutToken, credentials.keySecret);
    if (typeof orderId !== "string" || orderId !== claims.orderId) {
      throw new PaymentApiError(401, "Checkout session is invalid or expired.");
    }

    const [order, payments] = await Promise.all([
      razorpayRequest(`/orders/${encodeURIComponent(orderId)}`, credentials),
      razorpayRequest(`/orders/${encodeURIComponent(orderId)}/payments`, credentials)
    ]);
    if (order.amount !== claims.amount || order.currency !== "INR") {
      throw new PaymentApiError(400, "Payment details do not match this order.");
    }

    const matchingPayments = Array.isArray(payments.items)
      ? payments.items.filter((payment) => payment.order_id === orderId &&
          payment.amount === claims.amount && payment.currency === "INR")
      : [];
    if (matchingPayments.some((payment) => payment.status === "captured")) {
      return response.status(200).json(paymentResponse(claims, "paid"));
    }
    if (matchingPayments.length && matchingPayments.every((payment) => payment.status === "failed")) {
      return response.status(200).json(paymentResponse(claims, "failed"));
    }
    return response.status(200).json(paymentResponse(claims, "pending"));
  } catch (error) {
    return sendApiError(response, error);
  }
}
