import { getRequestConfig } from "next-intl/server";
import { mergeProductMessages } from "@platform/module-contracts";

import { productWebContributions } from "../composition/product";
import { routing } from "./routing";
import enMessages from "../messages/en.json";
import frMessages from "../messages/fr.json";
import nlMessages from "../messages/nl.json";

const messagesByLocale = {
  en: enMessages,
  fr: frMessages,
  nl: nlMessages,
} as const;

export default getRequestConfig(async ({ requestLocale }) => {
  // This typically corresponds to the `[locale]` segment
  let locale = await requestLocale;

  // Ensure that a valid locale is used
  if (!locale || !routing.locales.includes(locale as typeof routing.locales[number])) {
    locale = routing.defaultLocale;
  }
  const baseMessages = messagesByLocale[locale as keyof typeof messagesByLocale];

  return {
    locale,
    messages: mergeProductMessages(baseMessages, productWebContributions, locale as "en" | "nl" | "fr"),
  };
});
