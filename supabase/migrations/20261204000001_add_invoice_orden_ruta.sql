-- Agregar orden_ruta persistente a public.invoice para conservar el orden de visita entre dispositivos y reinstalaciones

ALTER TABLE public.invoice
  ADD COLUMN IF NOT EXISTS orden_ruta integer DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_invoice_usuario_orden_ruta
  ON public.invoice (usuario_id, orden_ruta);

-- Actualizar get_invoices_vendedor para devolver ordenRuta y ordenar por él
CREATE OR REPLACE FUNCTION public.get_invoices_vendedor(p_vendedor_id uuid DEFAULT NULL)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
#variable_conflict use_column
DECLARE
  v_target_id uuid;
  v_is_ok     boolean;
  v_result    json;
BEGIN
  v_target_id := COALESCE(p_vendedor_id, auth.uid());

  IF v_target_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: no hay sesión activa';
  END IF;

  IF auth.uid() IS NOT NULL AND v_target_id <> auth.uid() THEN
    SELECT (public.is_admin() OR public.is_same_hierarchy(v_target_id)) INTO v_is_ok;
    IF NOT v_is_ok THEN
      RAISE EXCEPTION 'UNAUTHORIZED: no tienes permiso para ver la cartera de este vendedor';
    END IF;
  END IF;

  SELECT COALESCE(json_agg(
    json_build_object(
      'id', i.id::text,
      'nombreCliente', COALESCE(cl.nombre, ''),
      'apellidoCliente', COALESCE(cl.apellido, ''),
      'aliasCliente', COALESCE(cl.alias, ''),
      'documentoCliente', COALESCE(cl.documento, ''),
      'telefonocliente', COALESCE(cl.telefono, ''),
      'direccion', COALESCE(cl.direccion, ''),
      'cuotasPagas', COALESCE(
        NULLIF((SELECT COUNT(*) FROM public.cuotas cu WHERE cu.invoice_id = i.id AND cu.estado = 'pagada'), 0),
        (SELECT COUNT(*) FROM public.payments pay WHERE pay.invoice_id = i.id AND pay.amount > 0),
        0
      ),
      'cuotasVencidas', COALESCE((
        SELECT COUNT(*)
        FROM public.cuotas cu
        WHERE cu.invoice_id = i.id AND cu.estado IN ('pendiente','parcial','abonada') AND cu.fecha_vencimiento < CURRENT_DATE
      ), 0),
      'detalles', COALESCE((
        SELECT cp.valor
        FROM public.concepts cp
        WHERE cp.id = i.plazo_id
      ), ''),
      'estado', COALESCE(i.status, 'pendiente'),
      'estadoUsuario', COALESCE(p.rol, 'vendedor'),
      'facturaWriteDate', (EXTRACT(EPOCH FROM i.created_at) * 1000)::bigint,
      'latitud', COALESCE(i.latitud, cl.latitud),
      'longitud', COALESCE(i.longitud, cl.longitud),
      'previous_invoice_id', i.previous_invoice_id::text,
      'nombreUno', COALESCE(p.nombre || ' ' || COALESCE(p.apellido, ''), ''),
      'nombreDos', NULL,
      'nombreUsuario', COALESCE(p.nombre || ' ' || COALESCE(p.apellido, ''), ''),
      'pagos', COALESCE((
        SELECT json_agg(
          json_build_object(
            'id', pay.id::text,
            'amount', pay.amount,
            'payment_date', pay.payment_date,
            'method', pay.method
          ) ORDER BY pay.payment_date ASC, pay.created_at ASC
        )
        FROM public.payments pay
        WHERE pay.invoice_id = i.id
      ), '[]'::json),
      'cuotas', COALESCE((
        SELECT json_agg(
          json_build_object(
            'id', cu.id::text,
            'numero', cu.numero,
            'fecha_vencimiento', cu.fecha_vencimiento,
            'monto', cu.monto,
            'estado', cu.estado,
            'monto_pagado', COALESCE(cu.monto_pagado, 0)
          ) ORDER BY cu.numero ASC
        )
        FROM public.cuotas cu
        WHERE cu.invoice_id = i.id
      ), '[]'::json),
      'partnerId', i.client_id::text,
      'paymentTermId', i.plazo_id,
      'saldo', COALESCE(i.saldo, 0),
      'saldoVencido', COALESCE((
        SELECT SUM(cu.monto - COALESCE(cu.monto_pagado, 0))
        FROM public.cuotas cu
        WHERE cu.invoice_id = i.id AND cu.estado IN ('pendiente','parcial','abonada') AND cu.fecha_vencimiento < CURRENT_DATE
      ), 0),
      'usuarioId', i.usuario_id::text,
      'idVendedor', i.usuario_id::text,
      'valorCuota', COALESCE(
        (SELECT cu.monto FROM public.cuotas cu WHERE cu.invoice_id = i.id ORDER BY cu.numero LIMIT 1),
        CASE
          WHEN (SELECT cp.valor FROM public.concepts cp WHERE cp.id = i.plazo_id) ~ '^\d+'
            THEN ROUND(i.amount / GREATEST(1, (regexp_match((SELECT cp.valor FROM public.concepts cp WHERE cp.id = i.plazo_id), '(\d+)'))[1]::numeric), 2)
          ELSE i.amount
        END
      ),
      'valorInicial', COALESCE(i.amount, 0),
      'estadoMovil', 'pendiente',
      'fecha_vencimiento', (SELECT MAX(cu.fecha_vencimiento)::text FROM public.cuotas cu WHERE cu.invoice_id = i.id),
      'fecha', i.created_at::text,
      'ordenRuta', COALESCE(i.orden_ruta, 0),
      'num_cuotas', COALESCE(
        (SELECT cp.valor FROM public.concepts cp WHERE cp.id = i.plazo_id),
        (SELECT COUNT(*)::text FROM public.cuotas cu WHERE cu.invoice_id = i.id)
      )
    )
    ORDER BY COALESCE(NULLIF(i.orden_ruta, 0), 999999999) ASC, i.created_at DESC
  ), '[]'::json) INTO v_result
  FROM public.invoice i
  JOIN public.clients cl ON cl.id = i.client_id
  LEFT JOIN public.profiles p ON p.id = i.usuario_id
  WHERE i.usuario_id = v_target_id
    AND i.saldo > 0
    AND COALESCE(i.castigado, false) = false;

  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_invoices_vendedor(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_invoices_vendedor(uuid) TO service_role;

-- RPC en lote para actualizar orden_ruta de facturas desde el dispositivo
CREATE OR REPLACE FUNCTION public.rpc_set_invoices_orden_ruta(p_orders jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_uid  uuid;
  v_item jsonb;
  v_id   uuid;
  v_ord  integer;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: no hay sesión activa';
  END IF;

  IF p_orders IS NULL OR jsonb_typeof(p_orders) <> 'array' THEN
    RETURN;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_orders)
  LOOP
    BEGIN
      v_id  := (v_item->>'id')::uuid;
      v_ord := COALESCE((v_item->>'orden')::integer, 0);
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    IF v_id IS NOT NULL AND v_ord > 0 THEN
      UPDATE public.invoice
      SET orden_ruta = v_ord
      WHERE id = v_id
        AND (
          usuario_id = v_uid
          OR public.is_admin()
          OR public.is_same_hierarchy(usuario_id)
        );
    END IF;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_set_invoices_orden_ruta(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_set_invoices_orden_ruta(jsonb) TO service_role;
