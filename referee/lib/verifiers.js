import Ajv from "ajv";

const ajv = new Ajv({ allErrors: true, strict: false });

// Modular verifier registry — add "unit-test" or "security-scan" here later
export const verifiers = {
  "json-schema": ({ schema, output }) => {
    try {
      const validate = ajv.compile(schema);
      const valid = validate(output);
      return {
        passed: Boolean(valid),
        errors: valid ? [] : validate.errors,
      };
    } catch (err) {
      return {
        passed: false,
        errors: [{ message: `Invalid schema: ${err.message}` }],
      };
    }
  },
};

export function runVerifier(type, payload) {
  const fn = verifiers[type || "json-schema"];
  if (!fn) {
    return { passed: false, errors: [{ message: `Unknown verifier: ${type}` }] };
  }
  return fn(payload);
}