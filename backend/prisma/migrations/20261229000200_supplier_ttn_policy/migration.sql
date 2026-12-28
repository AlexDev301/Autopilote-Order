ALTER TABLE supplies
  ADD COLUMN ttn_replacement_mode TEXT NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN ttn_stop_keys TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN ttn_stop_crm_ids INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

ALTER TABLE orders
  ADD COLUMN ttn_seen_statuses TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Учитываем переходы из синхронизации, ручной правки и мониторинга.
-- Храним только уникальные коды, без переписывания существующих заказов.
CREATE FUNCTION remember_ttn_statuses() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.supplier_id IS DISTINCT FROM NEW.supplier_id OR
     OLD.supplier_order_id IS DISTINCT FROM NEW.supplier_order_id OR
     OLD.placed_at IS DISTINCT FROM NEW.placed_at THEN
    NEW.ttn_seen_statuses := ARRAY[]::TEXT[];
  ELSIF NEW.placed_at IS NOT NULL THEN
    NEW.ttn_seen_statuses := ARRAY(
      SELECT DISTINCT code FROM unnest(NEW.ttn_seen_statuses || ARRAY[
        's:' || OLD.supplier_status_code, 's:' || NEW.supplier_status_code,
        'c:' || OLD.crm_status_id::text, 'c:' || NEW.crm_status_id::text
      ]) code WHERE code IS NOT NULL
    );
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER remember_ttn_statuses BEFORE UPDATE OF supplier_status_code, crm_status_id, supplier_id, supplier_order_id, placed_at
ON orders FOR EACH ROW WHEN (OLD.supplier_status_code IS DISTINCT FROM NEW.supplier_status_code OR
  OLD.crm_status_id IS DISTINCT FROM NEW.crm_status_id OR OLD.placed_at IS DISTINCT FROM NEW.placed_at OR
  OLD.supplier_id IS DISTINCT FROM NEW.supplier_id OR OLD.supplier_order_id IS DISTINCT FROM NEW.supplier_order_id)
EXECUTE FUNCTION remember_ttn_statuses();
