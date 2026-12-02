-- Refresh the prepared financial archive in the same transaction that erases
-- the user. This closes the gap between the provider cancellation hook and the
-- cascading delete, including receipts committed while cancellation was running.
CREATE OR REPLACE FUNCTION public.archive_account_billing_before_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.account_closure
  SET billing_archive = coalesce(billing_archive, '{}'::jsonb) || jsonb_build_object(
    'payments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'paymentId', payment_id, 'paymentProvider', payment_provider,
        'providerCustomerId', coalesce(provider_customer_id, dodo_customer_id),
        'priceExclVat', price_excl_vat, 'vatAmount', vat_amount, 'priceInclVat', price_incl_vat,
        'currency', currency, 'status', payment_status, 'refundStatus', refund_status, 'createdAt', created_at
      )) FROM public.subscription_payments WHERE user_id = OLD.id
    ), '[]'::jsonb),
    'credits', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'paymentId', payment_id, 'paymentProvider', payment_provider,
        'providerCustomerId', coalesce(provider_customer_id, dodo_customer_id),
        'priceExclVat', price_excl_vat, 'vatAmount', vat_amount, 'priceInclVat', price_incl_vat,
        'currency', currency, 'status', payment_status, 'createdAt', created_at
      )) FROM public.credit_purchases WHERE user_id = OLD.id
    ), '[]'::jsonb),
    'orders', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'paymentId', payment_id, 'paymentProvider', payment_provider, 'providerCustomerId', provider_customer_id,
        'subtotalAmount', subtotal_amount, 'taxAmount', tax_amount, 'totalAmount', total_amount,
        'currency', currency, 'status', status, 'createdAt', created_at
      )) FROM public.transaction_orders WHERE user_id = OLD.id
    ), '[]'::jsonb)
  ), updated_at = now()
  WHERE user_id = OLD.id;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER archive_account_billing_before_delete
BEFORE DELETE ON public."user"
FOR EACH ROW EXECUTE FUNCTION public.archive_account_billing_before_delete();

--> statement-breakpoint
-- Refresh the prepared financial archive in the same transaction that erases
-- the user. This closes the gap between the provider cancellation hook and the
-- cascading delete, including receipts committed while cancellation was running.
CREATE OR REPLACE FUNCTION public.archive_account_billing_before_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.account_closure
  SET billing_archive = coalesce(billing_archive, '{}'::jsonb) || jsonb_build_object(
    'payments', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'paymentId', payment_id, 'paymentProvider', payment_provider,
        'providerCustomerId', coalesce(provider_customer_id, dodo_customer_id),
        'priceExclVat', price_excl_vat, 'vatAmount', vat_amount, 'priceInclVat', price_incl_vat,
        'currency', currency, 'status', payment_status, 'refundStatus', refund_status, 'createdAt', created_at,
        'financialReversals', coalesce(payment_snapshot->'financialReversals', '[]'::jsonb)
      )) FROM public.subscription_payments WHERE user_id = OLD.id
    ), '[]'::jsonb),
    'credits', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'paymentId', payment_id, 'paymentProvider', payment_provider,
        'providerCustomerId', coalesce(provider_customer_id, dodo_customer_id),
        'priceExclVat', price_excl_vat, 'vatAmount', vat_amount, 'priceInclVat', price_incl_vat,
        'currency', currency, 'status', payment_status, 'createdAt', created_at,
        'refund', payment_snapshot->'adminRefund'
      )) FROM public.credit_purchases WHERE user_id = OLD.id
    ), '[]'::jsonb),
    'orders', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'paymentId', payment_id, 'paymentProvider', payment_provider, 'providerCustomerId', provider_customer_id,
        'subtotalAmount', subtotal_amount, 'taxAmount', tax_amount, 'totalAmount', total_amount,
        'currency', currency, 'status', status, 'createdAt', created_at,
        'refund', refund_snapshot->'adminRefund'
      )) FROM public.transaction_orders WHERE user_id = OLD.id
    ), '[]'::jsonb)
  ), updated_at = now()
  WHERE user_id = OLD.id;
  RETURN OLD;
END;
$$;
