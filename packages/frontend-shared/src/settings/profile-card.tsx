"use client";

import { errorContent } from "../errors";
import * as React from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Camera, Check, ChevronsUpDown, Loader2 } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useForm } from "react-hook-form";
import { toast } from "../toast";
import { profileSchema, type ProfileFormValues } from "@platform/contracts";

import type { CountryLocale, SettingsCardsDeps } from "./deps";
import { useHydratedPending } from "./use-hydrated-pending";

const COUNTRY_LOCALES = ["en", "fr", "nl"] as const satisfies readonly CountryLocale[];

/** Turns an ISO 3166-1 alpha-2 code into its regional-indicator flag emoji. */
function getFlagEmoji(countryCode: string): string {
  const codePoints = countryCode
    .toUpperCase()
    .split("")
    .map((char) => 127397 + char.charCodeAt(0));
  return String.fromCodePoint(...codePoints);
}

export function createProfileCard(deps: SettingsCardsDeps) {
  const {
    Avatar,
    AvatarFallback,
    AvatarImage,
    Button,
    Card,
    CardContent,
    CardDescription,
    CardFooter,
    CardHeader,
    CardTitle,
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
    Input,
    Popover,
    PopoverContent,
    PopoverTrigger,
  } = deps.ui;
  const { useSession, updateUser } = deps.auth;
  const { cn, useRouter, getCountries, queryKeys, onProfileUpdated } = deps;

  return function ProfileCard() {
    const t = useTranslations("settings.profile");
    const locale = useLocale();
    const router = useRouter();
    const { data: session, isPending: isSessionPending } = useSession();
    const isPending = useHydratedPending(isSessionPending);
    const fileInputRef = React.useRef<HTMLInputElement>(null);
    const [countryOpen, setCountryOpen] = React.useState(false);

    const countryLocale = COUNTRY_LOCALES.find((candidate) => candidate === locale) ?? "en";

    const countriesQuery = useQuery({
      queryKey: queryKeys.countries(locale),
      queryFn: () => getCountries(countryLocale),
    });

    const form = useForm<ProfileFormValues>({
      resolver: zodResolver(profileSchema),
      defaultValues: {
        name: "",
        image: "",
        phone: "",
        street: "",
        number: "",
        zipcode: "",
        town: "",
        countryId: "",
      },
    });

    // Update form values when session loads
    React.useEffect(() => {
      if (session?.user) {
        form.reset({
          name: session.user.name || "",
          image: session.user.image || "",
          phone: session.user.phone || "",
          street: session.user.street || "",
          number: session.user.number || "",
          zipcode: session.user.zipcode || "",
          town: session.user.town || "",
          countryId: session.user.countryId || "",
        });
      }
    }, [session, form]);

    const { isSubmitting } = form.formState;

    const handleAvatarClick = () => {
      fileInputRef.current?.click();
    };

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      form.clearErrors("image");

      if (!file.type.startsWith("image/")) {
        form.setError("image", { message: t("invalidFileType") });
        event.target.value = "";
        return;
      }
      if (file.size > 500 * 1024) {
        form.setError("image", { message: t("fileTooLarge") });
        event.target.value = "";
        return;
      }

      const img = new Image();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      const objectUrl = URL.createObjectURL(file);
      img.onload = () => {
        const maxSize = 256;
        let { width, height } = img;
        if (width > height && width > maxSize) {
          height = (height * maxSize) / width;
          width = maxSize;
        } else if (height > maxSize) {
          width = (width * maxSize) / height;
          height = maxSize;
        }
        canvas.width = width;
        canvas.height = height;
        ctx?.drawImage(img, 0, 0, width, height);
        form.setValue("image", canvas.toDataURL("image/jpeg", 0.8), { shouldDirty: true });
        form.clearErrors("image");
        URL.revokeObjectURL(objectUrl);
      };
      img.onerror = () => {
        form.setError("image", { message: t("invalidFileType") });
        URL.revokeObjectURL(objectUrl);
      };
      img.src = objectUrl;
    };

    async function onSubmit(values: ProfileFormValues) {
      const { error } = await updateUser({
        name: values.name,
        image: values.image || undefined,
        phone: values.phone || undefined,
        street: values.street || undefined,
        number: values.number || undefined,
        zipcode: values.zipcode || undefined,
        town: values.town || undefined,
        countryId: values.countryId || undefined,
      });

      if (error) {
        form.setError("root", { message: error.message || t("error") });
      } else {
        toast.success(t("success"));

        const userId = session?.user?.id;
        if (onProfileUpdated && userId) {
          await onProfileUpdated(userId);
        }

        router.refresh();
      }
    }

    if (isPending) {
      return (
        <Card>
          <CardHeader>
            <CardTitle>{t("title")}</CardTitle>
            <CardDescription>{t("description")}</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </CardContent>
        </Card>
      );
    }

    const initials = session?.user?.name
      ?.split(" ")
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);

    const countries = countriesQuery.data ?? [];
    const countriesLoading = countriesQuery.isLoading;

    const selectedCountry = countries.find(
      (c) => c.id === form.watch("countryId")
    );

    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{t("description")}</CardDescription>
        </CardHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)}>
            <CardContent className="space-y-6">
              {form.formState.errors.root && (
                <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                  {form.formState.errors.root.message}
                </div>
              )}

              {/* Two column layout on large screens */}
              <div className="grid gap-6 lg:grid-cols-2">
                {/* Personal Information Section */}
                <div className="rounded-lg border bg-card p-6 space-y-6">
                  <h3 className="text-sm font-semibold">{t("personalInfo")}</h3>

                  {/* Avatar Upload */}
                  <div className="space-y-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      aria-describedby={form.formState.errors.image ? "avatar-upload-error" : "avatar-upload-hint"}
                      type="button"
                      onClick={handleAvatarClick}
                      className="group relative cursor-pointer"
                    >
                      <Avatar className="h-20 w-20">
                        <AvatarImage
                          src={form.watch("image") || session?.user?.image || undefined}
                          alt={form.watch("name") || session?.user?.name || "User"}
                        />
                        <AvatarFallback className="text-xl">{initials || "U"}</AvatarFallback>
                      </Avatar>
                      <div className="absolute inset-0 flex items-center justify-center rounded-full bg-black/50 opacity-0 transition-opacity group-hover:opacity-100">
                        <Camera className="h-6 w-6 text-white" />
                      </div>
                    </button>
                    <p className="text-xs text-muted-foreground" id="avatar-upload-hint">{t("avatarHint")}</p>
                    {form.formState.errors.image?.message ? <p className="text-sm text-destructive" id="avatar-upload-error" role="alert">{errorContent(<>{form.formState.errors.image.message}</>)}</p> : null}
                  </div>

                  <FormField
                    control={form.control}
                    name="name"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("name")}</FormLabel>
                        <FormControl>
                          <Input
                            maxLength={255}
                            placeholder={t("namePlaceholder")}
                            disabled={isSubmitting}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  {/* Email (read-only) */}
                  <div className="space-y-2">
                    <label className="text-sm font-medium">{t("email")}</label>
                    <Input
                      value={session?.user?.email || ""}
                      disabled
                      className="bg-muted"
                    />
                    <p className="text-xs text-muted-foreground">
                      {t("emailHint")}
                    </p>
                  </div>
                </div>

                {/* Address Section */}
                <div className="rounded-lg border bg-card p-6 space-y-6">
                  <h3 className="text-sm font-semibold">{t("addressInfo")}</h3>

                  <FormField
                    control={form.control}
                    name="phone"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t("phone")}</FormLabel>
                        <FormControl>
                          <Input
                            maxLength={64}
                            placeholder={t("phonePlaceholder")}
                            disabled={isSubmitting}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <div className="grid gap-4 sm:grid-cols-3">
                    <FormField
                      control={form.control}
                      name="street"
                      render={({ field }) => (
                        <FormItem className="sm:col-span-2">
                          <FormLabel>{t("street")}</FormLabel>
                          <FormControl>
                            <Input
                              maxLength={255}
                              placeholder={t("streetPlaceholder")}
                              disabled={isSubmitting}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="number"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t("number")}</FormLabel>
                          <FormControl>
                            <Input
                              maxLength={64}
                              placeholder={t("numberPlaceholder")}
                              disabled={isSubmitting}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <FormField
                      control={form.control}
                      name="zipcode"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t("zipcode")}</FormLabel>
                          <FormControl>
                            <Input
                              maxLength={64}
                              placeholder={t("zipcodePlaceholder")}
                              disabled={isSubmitting}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    <FormField
                      control={form.control}
                      name="town"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t("town")}</FormLabel>
                          <FormControl>
                            <Input
                              maxLength={255}
                              placeholder={t("townPlaceholder")}
                              disabled={isSubmitting}
                              {...field}
                            />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <FormField
                    control={form.control}
                    name="countryId"
                    render={({ field }) => (
                      <FormItem className="flex flex-col">
                        <FormLabel>{t("country")}</FormLabel>
                        <Popover open={countryOpen} onOpenChange={setCountryOpen}>
                          <PopoverTrigger asChild>
                            <FormControl>
                              <Button
                                variant="outline"
                                role="combobox"
                                aria-expanded={countryOpen}
                                className={cn(
                                  "w-full justify-between",
                                  !field.value && "text-muted-foreground"
                                )}
                                disabled={isSubmitting || countriesLoading}
                              >
                                {countriesLoading ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : selectedCountry ? (
                                  <span>
                                    {getFlagEmoji(selectedCountry.code)}{" "}
                                    {selectedCountry.name}
                                  </span>
                                ) : (
                                  t("countryPlaceholder")
                                )}
                                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                              </Button>
                            </FormControl>
                          </PopoverTrigger>
                          <PopoverContent className="w-full p-0" align="start">
                            <Command>
                              <CommandInput
                                placeholder={t("countrySearchPlaceholder")}
                              />
                              <CommandList>
                                <CommandEmpty>
                                  {t("countryNotFound")}
                                </CommandEmpty>
                                <CommandGroup>
                                  {countries.map((country) => (
                                    <CommandItem
                                      key={country.id}
                                      value={`${country.name} ${country.code}`}
                                      onSelect={() => {
                                        form.setValue("countryId", country.id, {
                                          shouldDirty: true,
                                          shouldValidate: true,
                                        });
                                        setCountryOpen(false);
                                      }}
                                    >
                                      <Check
                                        className={cn(
                                          "mr-2 h-4 w-4",
                                          field.value === country.id
                                            ? "opacity-100"
                                            : "opacity-0"
                                        )}
                                      />
                                      {getFlagEmoji(country.code)} {country.name}
                                    </CommandItem>
                                  ))}
                                </CommandGroup>
                              </CommandList>
                            </Command>
                          </PopoverContent>
                        </Popover>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </div>
            </CardContent>
            <CardFooter className="mt-6">
              <Button type="submit" disabled={isSubmitting}>
                {isSubmitting ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {t("saving")}
                  </>
                ) : (
                  t("save")
                )}
              </Button>
            </CardFooter>
          </form>
        </Form>
      </Card>
    );
  };
}
