-- New failure reason only. Existing orders retain their recorded reasons.
ALTER TYPE "fail_reason" ADD VALUE IF NOT EXISTS 'PAYMENT_METHOD_MISMATCH';
