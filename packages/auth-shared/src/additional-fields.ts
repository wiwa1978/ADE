import { DATE_FORMATS, TIME_FORMATS, DEFAULT_DATE_TIME_PREFERENCES } from "./date-time";
import { z } from "zod";

export const authAdditionalUserFields = {
  role: {
    type: "string",
    input: false,
    defaultValue: "user",
  },
  locale: {
    type: "string",
    required: false,
    defaultValue: "en",
  },
  dateFormat: {
    type: DATE_FORMATS.slice(),
    required: false,
    defaultValue: DEFAULT_DATE_TIME_PREFERENCES.dateFormat,
    validator: { input: z.enum(DATE_FORMATS) },
  },
  timeFormat: {
    type: TIME_FORMATS.slice(),
    required: false,
    defaultValue: DEFAULT_DATE_TIME_PREFERENCES.timeFormat,
    validator: { input: z.enum(TIME_FORMATS) },
  },
  phone: {
    type: "string",
    required: false,
  },
  street: {
    type: "string",
    required: false,
  },
  number: {
    type: "string",
    required: false,
  },
  zipcode: {
    type: "string",
    required: false,
  },
  town: {
    type: "string",
    required: false,
  },
  countryId: {
    type: "string",
    required: false,
  },
} as const;

export type AuthAdditionalUserFields = typeof authAdditionalUserFields;
