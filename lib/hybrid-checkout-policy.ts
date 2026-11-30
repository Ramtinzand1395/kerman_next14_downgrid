export function splitCheckout(total: number, available: number, minimum: number) {
  const preferred = Math.min(total, available);
  const remainder = total - preferred;
  const adjusted = preferred > 0 && remainder > 0 && remainder < minimum && total >= minimum;
  const walletAmount = adjusted ? total - minimum : preferred;
  const gatewayAmount = total - walletAmount;
  return {
    walletAmount, gatewayAmount, adjusted, blocked: gatewayAmount > 0 && gatewayAmount < minimum,
    postPurchaseBalance: available - walletAmount,
  };
}
