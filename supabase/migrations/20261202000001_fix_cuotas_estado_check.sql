-- Permitir estado 'parcial' en public.cuotas (usado por rpc_register_payment en abonos parciales)
ALTER TABLE public.cuotas
  DROP CONSTRAINT IF EXISTS installments_estado_check;

ALTER TABLE public.cuotas
  ADD CONSTRAINT installments_estado_check
  CHECK (estado IN ('pendiente', 'parcial', 'pagada', 'pagado', 'paga', 'vencida', 'mora', 'cancelado', 'anulada')) NOT VALID;
