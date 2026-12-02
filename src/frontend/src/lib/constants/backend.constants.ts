/**
 * The largest Candid argument, in bytes, that a call to the backend should carry. It mirrors
 * `MAX_INGRESS_ARG_BYTES` in the backend's `shared::ingress`: message inspection refuses a larger
 * argument before the backend pays to accept the message.
 */
export const MAX_BACKEND_INGRESS_ARG_BYTES = 160 * 1024;
