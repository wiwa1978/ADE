import { z } from "zod";

export const countrySchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
});

export const profileSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(255, "Name must be 255 characters or fewer"),
  image: z.string().optional().or(z.literal("")),
  phone: z.string().trim().max(64, "Phone number must be 64 characters or fewer").optional().or(z.literal("")),
  street: z.string().trim().min(1, "Street is required").max(255, "Street must be 255 characters or fewer"),
  number: z.string().trim().min(1, "Number is required").max(64, "Number must be 64 characters or fewer"),
  zipcode: z.string().trim().min(1, "Zipcode is required").max(64, "Zipcode must be 64 characters or fewer"),
  town: z.string().trim().min(1, "Town is required").max(255, "Town must be 255 characters or fewer"),
  countryId: z.string().trim().min(1, "Country is required").max(255, "Country must be 255 characters or fewer"),
});

export const emailChangeSchema = z.object({
  newEmail: z.string().trim().max(320, "Email must be 320 characters or fewer").email("Please enter a valid email"),
});

export type Country = z.infer<typeof countrySchema>;
export type ProfileFormValues = z.infer<typeof profileSchema>;
export type EmailChangeFormValues = z.infer<typeof emailChangeSchema>;
