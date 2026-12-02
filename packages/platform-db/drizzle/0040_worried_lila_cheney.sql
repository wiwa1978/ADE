CREATE INDEX "metered_operation_saved_result_idx" ON "metered_operation" USING btree ("user_id","fingerprint","created_at");
