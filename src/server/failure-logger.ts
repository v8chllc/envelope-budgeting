export type FailureLogger = (failure: {
  severity: "error";
  event: "authentication_delivery_failure";
  errorCode: "AUTH_DELIVERY_FAILED";
}) => void;

// Only these fixed fields cross the logging boundary; no supplied values.
export const logFailure: FailureLogger = () => {
  console.error(JSON.stringify({ event: "authentication_delivery_failure", errorCode: "AUTH_DELIVERY_FAILED" }));
};
