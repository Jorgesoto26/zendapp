import AppBackground from '../../components/AppBackground';
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { View, Text, StyleSheet, FlatList, TextInput, ActivityIndicator, TouchableOpacity, Animated, BackHandler, Alert, RefreshControl, Dimensions, Platform, Image } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation, useNavigationState } from '@react-navigation/native';
import Modal from 'react-native-modal';
import Icon from 'react-native-vector-icons/FontAwesome';
import Toast from 'react-native-toast-message';
import ItemPayments from './components/itemPayments';
import { getData, getDbConnection, healCuotasFechas } from '../../database/db';
import { eventBus, EVENTS } from '../../utils/eventBus';
import { FormatMoneyDecimales } from '../../utils/utilities';
import { apple } from '../../theme/appleTheme';
import { zendapp } from '../../theme/zendappTheme';
import { appAlert } from '../../components/AppAlert';
import { useAuth } from '../../context/AuthContext';
import { getCajaActual, cerrarCaja } from '../../services/cajaService';
import { SyncWithSupabase, SyncCajaAndMovimientos } from '../../utils/sync';
import { clearAllLocalData } from '../../utils/clearLocal';
import { getInvoice } from '../../services/services';
import { supabase } from '../../lib/supabase';
import { getSignedUrl } from '../../services/multimediaService';
import PaymentReceiptModal from '../../components/PaymentReceiptModal';
import AnimatedSegmentedControl from '../../components/AnimatedSegmentedControl';
import { SkeletonList, SkeletonPaymentCard } from '../../components/Skeleton';
import { calculateCuotasAtrasadas, calculateSaldoVencido } from '../../utils/moraHelper';
import UserHeaderBadge from '../../components/UserHeaderBadge';
import BillingAlertBanner from '../../components/BillingAlertBanner';
import ReorderTramitadosModal from './components/ReorderTramitadosModal';
import { useTranslation } from '../../i18n';
import { useHorizontalSwipe } from '../../hooks/useHorizontalSwipe';

const mapPaymentType = (id) => ({ 1: 'MENSUAL', 2: 'SEMANAL', 3: 'QUINCENAL' }[id] || '—');
const normalizeClient = (item, clientsByDoc = {}, latestPagoByFactura = {}, cuotasAtrasadasByFactura = {}, saldoVencidoByFactura = {}) => {
  const telFromRow = (item.telefono || item.celular || '').trim();
  const telFromClients = item.documento ? (clientsByDoc[item.documento] || '') : '';
  const isActualizado = (item.status || '').toLowerCase().trim() === 'actualizado';
  const p = latestPagoByFactura[String(item.id)];

  let tipoTramitado = null;
  let valorPagado = 0;
  let pendienteSync = false;

  if (p) {
    const v = Number(p.valor) || 0;
    valorPagado = v;
    if (p.tipo === 'nopago' || (p.tipo === 'pago' && v === 0)) {
      tipoTramitado = 'NO PAGO';
    } else if (p.tipo === 'parcial') {
      tipoTramitado = 'PARCIAL';
    } else {
      tipoTramitado = 'PAGO';
    }
    // Si estadoMovil es 'sincronizado', pendienteSync es false (2 chulitos azules).
    // Si estadoMovil !== 'sincronizado', pendienteSync es true (1 chulito gris).
    pendienteSync = (p.estadoMovil !== 'sincronizado');
  } else if (isActualizado) {
    tipoTramitado = 'PAGO';
    pendienteSync = true;
  }

  const cuotasFromDb = cuotasAtrasadasByFactura[String(item.id)];
  const cuotasAtrasadas = calculateCuotasAtrasadas(item, cuotasFromDb);
  const saldoVencidoFromDb = saldoVencidoByFactura[String(item.id)];
  const saldoVencido = calculateSaldoVencido(item, cuotasAtrasadas, saldoVencidoFromDb);
  const valorCuotaNum = Number(item.amount || item.valorCuota || 0);

  return {
    id: item.id,
    name: (item.name?.trim() || 'Sin nombre'),
    address: (item.address?.trim() || 'Sin dirección'),
    amount: valorCuotaNum,
    status: (item.status || '').toUpperCase().trim(),
    estadoPago: (item.estadoPago || '').toLowerCase().trim(),
    estadoMovil: (item.status || '').toLowerCase().trim(),
    paymentType: mapPaymentType(item.paymentType),
    time: item.time || '—',
    fecha: item.fecha || null,
    saldo: Number(item.saldo) || 0,
    cuotasPagas: Number(item.cuotasPagas) || 0,
    saldoVencido,
    cuotasVencidas: Number(item.cuotasVencidas) || 0,
    cuotasAtrasadas,
    num_cuotas: item.num_cuotas != null ? String(item.num_cuotas) : null,
    periodicidad: item.periodicidad || 'diario',
    pago_adelantado: Number(item.pago_adelantado) === 1,
    alias: item.alias || '',
    consecutivoTramitado: Number(item.consecutivoTramitado || 0),
    currency_code: item.currency_code || null,
    nombreUno: item.nombreUno?.trim() || '',
    apellidoUno: item.apellidoUno?.trim() || '',
    telefono: (telFromRow || telFromClients).trim(),
    latitud: item.latitud != null && item.latitud !== '' ? Number(item.latitud) : null,
    longitud: item.longitud != null && item.longitud !== '' ? Number(item.longitud) : null,
    documento: (item.documento || '').trim(),
    valorCredito: Number(item.valorInicial || item.valorCredito || 0) || 0,
    tipoTramitado,
    valorPagado,
    pendienteSync,
  };
};

const loadClientsFromDB = async () => {
  const db = await getDbConnection();
  const caja = await getCajaActual();
  const cajaId = caja?.id || null;
  const data = await getData(
    db,
    `SELECT
      id,
      nombreUno || ' ' || COALESCE(apellidoUno, '') AS name,
      direccion AS address,
      valorCuota AS amount,
      estadoMovil AS status,
      estado AS estadoPago,
      paymentTermId AS paymentType,
      strftime('%H:%M', fecha) AS time,
      fecha,
      saldo,
      cuotasPagas,
      saldoVencido,
      cuotasVencidas,
      num_cuotas,
      periodicidad,
      pago_adelantado,
      nombreUno,
      apellidoUno,
      celular,
      documento,
      latitud,
      longitud,
      valorInicial,
      currency_code,
      alias,
      consecutivoTramitado
     FROM facturas
     WHERE estadoMovil IS NOT NULL
       AND ((estadoMovil = 'pendiente' AND saldo > 0)
            OR estadoMovil = 'actualizado'
            OR id IN (SELECT idFactura FROM pagos WHERE (idCaja = ? OR date(substr(horaDispositivo,1,10)) = date('now','localtime'))))
     ORDER BY
       CASE WHEN consecutivoTramitado IS NULL OR consecutivoTramitado <= 0 THEN 999999999 ELSE consecutivoTramitado END ASC,
       CASE WHEN ordenRuta IS NULL OR ordenRuta <= 0 THEN 999999999 ELSE ordenRuta END ASC,
       rowid ASC`,
    [cajaId || '']
  );
  let clientsByDoc = {};
  try {
    const clientsRows = await getData(db, `SELECT documento, telefono FROM clients`);
    if (clientsRows) for (const c of clientsRows) if (c.documento) clientsByDoc[c.documento] = c.telefono || '';
  } catch { }

  // Cargar pagos locales de la caja/jornada actual para mapear trámite y sincronización en 1 sola consulta
  let latestPagoByFactura = {};
  try {
    const pagosWhere = cajaId
      ? `WHERE (idCaja = ? OR date(substr(horaDispositivo,1,10)) = date('now','localtime') OR estadoMovil IN ('actualizado', 'enviando'))`
      : `WHERE (date(substr(horaDispositivo,1,10)) = date('now','localtime') OR estadoMovil IN ('actualizado', 'enviando'))`;
    const pagosParams = cajaId ? [cajaId] : [];
    const pagosRows = await getData(
      db,
      `SELECT idFactura, tipo, valor, estadoMovil, id, horaDispositivo FROM pagos ${pagosWhere} ORDER BY horaDispositivo ASC, rowid ASC`,
      pagosParams
    );
    if (pagosRows) {
      for (const p of pagosRows) {
        if (p.idFactura) {
          latestPagoByFactura[String(p.idFactura)] = p;
        }
      }
    }
  } catch (errPagos) {
    console.log('Error loading pagos in loadClientsFromDB:', errPagos);
  }

  // Auto-curar fechas de cuotas desfasadas si existían facturas previas con desfase
  try {
    await healCuotasFechas(db);
  } catch (errHeal) {
    console.log('Error healing cuotas in loadClientsFromDB:', errHeal);
  }

  // Cargar conteo de cuotas y saldo vencido con fecha_vencimiento < hoy no pagadas en 1 sola consulta agrupada
  let cuotasAtrasadasByFactura = {};
  let saldoVencidoByFactura = {};
  try {
    const cuotasRows = await getData(
      db,
      `SELECT
         invoice_id,
         COUNT(*) AS count,
         SUM(monto - COALESCE(monto_pagado, 0)) AS saldo_vencido
       FROM cuotas
       WHERE estado != 'pagada'
         AND date(fecha_vencimiento) < date('now', 'localtime')
       GROUP BY invoice_id`
    );
    if (cuotasRows) {
      for (const row of cuotasRows) {
        if (row.invoice_id) {
          cuotasAtrasadasByFactura[String(row.invoice_id)] = Number(row.count) || 0;
          saldoVencidoByFactura[String(row.invoice_id)] = Math.max(0, Number(row.saldo_vencido) || 0);
        }
      }
    }
  } catch (errCuotas) {
    console.log('Error loading cuotas in loadClientsFromDB:', errCuotas);
  }

  return data.map(i => normalizeClient(i, clientsByDoc, latestPagoByFactura, cuotasAtrasadasByFactura, saldoVencidoByFactura));
};

const calculateStats = async (clients) => {
  const db = await getDbConnection();
  const caja = await getCajaActual();
  const cajaId = caja?.id || null;
  let collected = 0;
  try {
    let q = `SELECT SUM(CAST(valor AS REAL)) as total FROM pagos WHERE tipo != 'nopago'`;
    let p = [];
    if (cajaId) {
      q += ` AND (idCaja = ? OR date(substr(horaDispositivo,1,10)) = date('now','localtime'))`;
      p.push(cajaId);
    } else {
      q += ` AND date(substr(horaDispositivo,1,10)) = date('now','localtime')`;
    }
    const pagos = await getData(db, q, p);
    collected = Number(pagos[0]?.total || 0);
  } catch { collected = 0; }
  const processed = clients.filter(c => c.estadoMovil === 'actualizado');
  const pendingClients = clients.filter(c => c.estadoMovil === 'pendiente');
  const pendingAmount = pendingClients.reduce((s, c) => s + c.amount, 0);
  const totalVisits = clients.length;
  const progress = totalVisits > 0 ? Math.round((processed.length / totalVisits) * 100) : 0;
  return { pending: totalVisits, processed: processed.length, pendingAmount, collected, progress };
};

export default function Payments() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const fabBottom = Math.max(insets.bottom, 10) + 80;
  const { signOut, profile } = useAuth();
  const { t } = useTranslation();
  const userCurrency = profile?.currency_code || 'COP';
  const [showPending, setShowPending] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [clients, setClients] = useState([]);
  const [stats, setStats] = useState({ pending: 0, processed: 0, pendingAmount: 0, collected: 0, progress: 0 });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showLogout, setShowLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [orgLogo, setOrgLogo] = useState(null);
  const [receiptModalVisible, setReceiptModalVisible] = useState(false);
  const [activeReceipt, setActiveReceipt] = useState(null);
  const [reorderModalVisible, setReorderModalVisible] = useState(false);

  const handleShowReceipt = useCallback((receipt) => {
    setActiveReceipt(receipt);
    setReceiptModalVisible(true);
  }, []);

  const handleSaveReorder = useCallback(async (orderedItems) => {
    if (!orderedItems || orderedItems.length === 0) return;
    try {
      const db = await getDbConnection();
      for (let i = 0; i < orderedItems.length; i++) {
        await db.executeSql(
          `UPDATE facturas SET consecutivoTramitado = ?, ordenRuta = ? WHERE id = ?`,
          [i + 1, i + 1, String(orderedItems[i].id)]
        );
      }
      await db.executeSql(
        `INSERT OR REPLACE INTO consecutivoTramitado (id, valor) VALUES (1, ?)`,
        [orderedItems.length]
      );
      try {
        const pOrders = orderedItems.map((it, idx) => ({ id: String(it.id), orden: idx + 1 }));
        await supabase.rpc('rpc_set_invoices_orden_ruta', { p_orders: pOrders });
      } catch (eRpc) {
        console.log('rpc_set_invoices_orden_ruta reorder sync skipped/error:', eRpc?.message || eRpc);
      }
      await loadClients();
      Toast.show({ text1: 'Orden de ruta guardado' });
    } catch (e) {
      console.log('Error guardando orden de ruta:', e);
      Toast.show({ type: 'error', text1: 'No se pudo guardar el orden' });
    }
  }, [loadClients]);

  const handleTabChange = (pending) => {
    if (showPending === pending) return;
    setShowPending(pending);
  };

  const { panHandlers: swipeHandlers, animatedStyle: swipeAnimStyle } = useHorizontalSwipe({
    keys: ['pendientes', 'tramitados'],
    currentKey: showPending ? 'pendientes' : 'tramitados',
    onChange: (key) => handleTabChange(key === 'pendientes'),
  });

  const loadClients = useCallback(async () => {
    setLoading(true);
    try {
      let n = await loadClientsFromDB();
      // Si la base local de facturas está vacía (ej: recién logueado o recién borrado datos),
      // descargar inmediatamente desde Supabase
      if (n.length === 0) {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user) {
          try {
            await getInvoice(session.user.id, session.access_token);
            n = await loadClientsFromDB();
          } catch (e) { console.log('Auto fetch invoice error:', e); }
        }
      }
      setClients(n);
      setStats(await calculateStats(n));
      try {
        const db = await getDbConnection();
        const orgRows = await getData(db, 'SELECT * FROM organizaciones LIMIT 1');
        if (orgRows && orgRows.length > 0 && orgRows[0].logo_path) {
          try {
            const u = await getSignedUrl(orgRows[0].logo_path);
            setOrgLogo(u);
          } catch {
            setOrgLogo(orgRows[0].logo_path);
          }
        }
      } catch { }
    } catch (e) { console.error(e); } finally { setLoading(false); }
  }, []);
  const handlePaymentSuccess = useCallback(() => {
    setSearchText('');
    loadClients();
  }, [loadClients]);

  useEffect(() => {
    loadClients();
    const unsubClient = eventBus.on(EVENTS.CLIENT_CREATED, () => loadClients());
    const unsubPay = eventBus.on(EVENTS.PAYMENT_REGISTERED, () => handlePaymentSuccess());
    const unsubMov = eventBus.on(EVENTS.MOVEMENT_CHANGED, () => loadClients());
    const unsubSync = eventBus.on(EVENTS.SYNC_COMPLETED, () => loadClients());
    return () => {
      unsubClient();
      unsubPay();
      unsubMov();
      unsubSync();
    };
  }, [loadClients, handlePaymentSuccess]);

  useFocusEffect(
    useCallback(() => {
      setShowPending(true);
      loadClients();
    }, [loadClients])
  );

  const handleSyncAndRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      Toast.show({ text1: 'Sincronizando con servidor...' });
      await SyncWithSupabase(false);

      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        await getInvoice(session.user.id, session.access_token);
      }

      const n = await loadClientsFromDB();
      setClients(n);
      setStats(await calculateStats(n));
      try {
        const db = await getDbConnection();
        const orgRows = await getData(db, 'SELECT * FROM organizaciones LIMIT 1');
        if (orgRows && orgRows.length > 0 && orgRows[0].logo_path) {
          try {
            const u = await getSignedUrl(orgRows[0].logo_path);
            setOrgLogo(u);
          } catch {
            setOrgLogo(orgRows[0].logo_path);
          }
        }
      } catch { }
      Toast.show({ text1: 'Cartera actualizada' });
    } catch (e) {
      console.log('Error refreshing payments:', e);
      Toast.show({ text1: 'Error de sincronización', text2: e.message || String(e) });
    } finally {
      setRefreshing(false);
    }
  };

  const filteredClients = useMemo(() => clients.filter(c => (showPending ? (c.estadoMovil === 'pendiente' && c.saldo > 0 && c.estadoPago !== 'cancel') : (c.estadoMovil === 'actualizado')) && c.name.toLowerCase().includes(searchText.toLowerCase())), [clients, showPending, searchText]);



  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      const ok = await signOut();
      if (ok) {
        setShowLogout(false);
      }
    } catch (err) {
      console.log('handleLogout error:', err);
    } finally {
      setLoggingOut(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      const onBack = () => {
        // Si hay pantallas secundarias apiladas en el stack, permitir navegación natural
        if (navigation.canGoBack()) {
          navigation.goBack();
          return true;
        }
        // Solo abrir diálogo de confirmación de salida si estamos en la raíz de Pagos
        if (showLogout) {
          setShowLogout(false);
          return true;
        }
        setShowLogout(true);
        return true;
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
      return () => {
        sub.remove();
      };
    }, [navigation, showLogout])
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <AppBackground />
      {/* Header integrado estilo compacto con Visitas y Recaudo al lado derecho */}
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <View style={styles.titleSection}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              {orgLogo ? (
                <Image
                  source={{ uri: orgLogo }}
                  style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: '#EAECF0' }}
                  resizeMode="contain"
                />
              ) : null}
              <Text style={styles.largeTitle}>{t('payments.title')}</Text>
              <TouchableOpacity
                onPress={handleSyncAndRefresh}
                style={styles.syncBtn}
                disabled={refreshing}
                activeOpacity={0.7}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                {refreshing ? (
                  <ActivityIndicator size="small" color={zendapp.colors.primary} />
                ) : (
                  <Icon name="refresh" size={13} color={zendapp.colors.carbon} />
                )}
              </TouchableOpacity>
            </View>
            <UserHeaderBadge style={{ marginTop: 2, marginBottom: 1 }} />
            <Text style={styles.headerSub}>{filteredClients.length} {t('payments.clients_label')} · {showPending ? t('payments.to_visit') : t('payments.processed')}</Text>
          </View>

          {/* Mini Stats a la derecha del título: Visitas con barra + Recaudo */}
          <View style={styles.headerStats}>
            <View style={styles.statMiniItem}>
              <Text style={styles.statMiniLabel}>{t('payments.visits')}</Text>
              <Text style={styles.statMiniVal}>{stats.processed}<Text style={styles.statMiniMuted}>/{stats.pending}</Text></Text>
              <View style={styles.visitasBarBg}>
                <View style={[styles.visitasBarFill, { width: `${stats.progress}%` }]} />
              </View>
            </View>
            <View style={styles.statMiniSep} />
            <View style={styles.statMiniItem}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Text style={styles.statMiniLabel}>{t('payments.collection')}</Text>
                <View style={styles.percentBadge}>
                  <Text style={styles.percentText}>{stats.progress}%</Text>
                </View>
              </View>
              <Text style={styles.statMiniVal}>
                {FormatMoneyDecimales(stats.collected, userCurrency)}
                <Text style={styles.statMiniMuted}> / {FormatMoneyDecimales(stats.pendingAmount, userCurrency)}</Text>
              </Text>
            </View>
          </View>
        </View>

        {/* Search bar compacta */}
        <View style={styles.searchBar}>
          <Icon name="search" size={13} color={zendapp.colors.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder={t('payments.search_client')}
            placeholderTextColor={zendapp.colors.textMuted}
            value={searchText}
            onChangeText={setSearchText}
            returnKeyType="search"
            clearButtonMode="while-editing"
          />
          {searchText.length > 0 && (
            <TouchableOpacity onPress={() => setSearchText('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Icon name="times-circle" size={14} color={zendapp.colors.textMuted} />
            </TouchableOpacity>
          )}
        </View>

        {/* Segmented control con traslación fluida y nativa */}
        <AnimatedSegmentedControl
          options={[
            {
              key: 'pendientes',
              label: t('payments.to_visit'),
              icon: 'clock-o',
              badge: clients.filter(c => c.estadoMovil === 'pendiente' && c.saldo > 0).length,
            },
            {
              key: 'tramitados',
              label: t('payments.processed'),
              icon: 'check-circle',
              badge: clients.filter(c => c.estadoMovil === 'actualizado').length,
            },
          ]}
          selectedKey={showPending ? 'pendientes' : 'tramitados'}
          onChange={(key) => handleTabChange(key === 'pendientes')}
        />
      </View>

      <BillingAlertBanner />

      {loading && clients.length === 0 ? (
        <View style={{ flex: 1, paddingTop: 6 }}>
          <SkeletonList count={4} Component={SkeletonPaymentCard} />
        </View>
      ) : (
        <Animated.View style={[{ flex: 1 }, swipeAnimStyle]} {...swipeHandlers}>
          <FlatList
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingBottom: fabBottom + 70, paddingTop: 6 }}
            data={filteredClients}
            extraData={clients}
            keyExtractor={i => i.id.toString()}
            initialNumToRender={10}
            maxToRenderPerBatch={10}
            windowSize={5}
            removeClippedSubviews={false}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={handleSyncAndRefresh}
                tintColor={zendapp.colors.primary}
                colors={[zendapp.colors.primary]}
              />
            }
            renderItem={({ item }) => (
              <ItemPayments
                id={item.id}
                name={item.name}
                address={item.address}
                amount={item.amount}
                status={item.status}
                time={item.time}
                fecha={item.fecha}
                paymentType={item.paymentType}
                estadoPago={item.estadoPago}
                saldo={item.saldo}
                cuotasPagas={item.cuotasPagas}
                saldoVencido={item.saldoVencido}
                cuotasVencidas={item.cuotasVencidas}
                cuotasAtrasadas={item.cuotasAtrasadas}
                num_cuotas={item.num_cuotas}
                periodicidad={item.periodicidad}
                pago_adelantado={item.pago_adelantado}
                currency_code={item.currency_code}
                nombreUno={item.nombreUno}
                apellidoUno={item.apellidoUno}
                valorCuota={item.amount}
                estadoMovil={item.estadoMovil}
                telefono={item.telefono}
                latitud={item.latitud}
                longitud={item.longitud}
                documento={item.documento}
                valorCredito={item.valorCredito}
                tipoTramitado={item.tipoTramitado}
                valorPagado={item.valorPagado}
                pendienteSync={item.pendienteSync}
                onPaymentSuccess={handlePaymentSuccess}
                onShowReceipt={handleShowReceipt}
              />
            )}
            ListEmptyComponent={
              <View style={styles.empty}>
                <View style={styles.emptyIcon}><Icon name="search" size={22} color={zendapp.colors.border} /></View>
                <Text style={styles.emptyTitle}>Sin resultados</Text>
                <Text style={styles.emptySub}>{searchText ? 'Prueba otro término de búsqueda' : showPending ? 'No hay clientes por visitar' : 'No hay tramitados'}</Text>
              </View>
            }
          />
        </Animated.View>
      )}

      <Modal isVisible={showLogout} onBackdropPress={() => setShowLogout(false)} backdropOpacity={0.4} animationIn="slideInUp" animationOut="slideOutDown">
        <View style={styles.logoutSheet}>
          <View style={styles.logoutHandle} />
          <View style={styles.logoutIcon}><Icon name="sign-out" size={22} color={zendapp.colors.primary} /></View>
          <Text style={styles.logoutTitle}>¿Cerrar sesión?</Text>
          <Text style={styles.logoutSub}>Saldrás de tu cuenta y volverás al inicio de sesión.</Text>
          <View style={styles.logoutActions}>
            <TouchableOpacity style={styles.logoutCancel} onPress={() => setShowLogout(false)}><Text style={styles.logoutCancelText}>Cancelar</Text></TouchableOpacity>
            <TouchableOpacity style={styles.logoutConfirm} onPress={handleLogout} disabled={loggingOut}>{loggingOut ? <ActivityIndicator color="#fff" /> : <Text style={styles.logoutConfirmText}>Cerrar sesión</Text>}</TouchableOpacity>
          </View>
        </View>
      </Modal>

      <PaymentReceiptModal
        visible={receiptModalVisible}
        onClose={() => setReceiptModalVisible(false)}
        receiptData={activeReceipt}
      />

      {!showPending && filteredClients.some((c) => Number(c.saldo) > 0) && (
        <TouchableOpacity
          style={[styles.fab, { bottom: fabBottom }]}
          onPress={() => setReorderModalVisible(true)}
          activeOpacity={0.85}
        >
          <Icon name="bars" size={18} color="#FFFFFF" />
        </TouchableOpacity>
      )}

      <ReorderTramitadosModal
        visible={reorderModalVisible}
        clients={filteredClients.filter((c) => Number(c.saldo) > 0)}
        onClose={() => setReorderModalVisible(false)}
        onSave={handleSaveReorder}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },
  header: { backgroundColor: 'rgba(255, 255, 255, 0.90)', paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12, borderBottomWidth: 1, borderColor: 'rgba(234, 236, 240, 0.8)' },
  headerTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  titleSection: { flex: 1 },
  largeTitle: { fontSize: 26, fontWeight: '800', color: zendapp.colors.carbon, letterSpacing: -0.6 },
  syncBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#F1F3F7',
    borderWidth: 1,
    borderColor: '#D0D5DD',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoutHeaderBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerSub: { fontSize: 12, color: zendapp.colors.textSecondary, marginTop: 1, fontWeight: '500' },
  headerStats: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(248, 249, 250, 0.75)', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(234, 236, 240, 0.8)', paddingVertical: 6, paddingHorizontal: 10, gap: 10 },
  statMiniItem: { alignItems: 'flex-start' },
  statMiniLabel: { fontSize: 9, fontWeight: '700', color: zendapp.colors.textSecondary, letterSpacing: 0.3 },
  statMiniVal: { fontSize: 12, fontWeight: '800', color: zendapp.colors.carbon },
  statMiniMuted: { fontSize: 10, fontWeight: '500', color: zendapp.colors.textMuted },
  visitasBarBg: { width: 50, height: 4, backgroundColor: '#EAECF0', borderRadius: 2, overflow: 'hidden', marginTop: 3 },
  visitasBarFill: { height: '100%', backgroundColor: zendapp.colors.success, borderRadius: 2 },
  percentBadge: { backgroundColor: '#ECFDF5', borderWidth: 1, borderColor: '#A7F3D0', paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 },
  percentText: { fontSize: 9, fontWeight: '700', color: zendapp.colors.success },
  statMiniSep: { width: 1, height: 26, backgroundColor: '#EAECF0' },
  searchBar: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(248, 249, 250, 0.75)', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(234, 236, 240, 0.8)', paddingHorizontal: 12, height: 40, marginTop: 10 },
  searchInput: { flex: 1, fontSize: 14, color: zendapp.colors.carbon, paddingVertical: 0 },
  segment: { flexDirection: 'row', backgroundColor: 'rgba(241, 243, 247, 0.75)', borderRadius: 10, padding: 3, marginTop: 10, position: 'relative' },
  segActiveBg: {
    position: 'absolute',
    top: 3,
    bottom: 3,
    left: 3,
    backgroundColor: 'rgba(255, 255, 255, 0.92)',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#D0D5DD',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 1 },
        shadowOpacity: 0.08,
        shadowRadius: 2,
      },
      android: {
        elevation: 0,
      },
    }),
  },
  segOpt: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 7, zIndex: 1 },
  segText: { fontSize: 12, fontWeight: '600', color: zendapp.colors.textSecondary },
  segTextActive: { color: zendapp.colors.carbon, fontWeight: '700' },
  countBadge: { backgroundColor: '#E4E7EC', paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, minWidth: 20, alignItems: 'center' },
  countBadgeActive: { backgroundColor: zendapp.colors.carbon },
  countText: { fontSize: 10, fontWeight: '700', color: zendapp.colors.textSecondary },
  countTextActive: { color: '#FFFFFF' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 32 },
  loadingText: { marginTop: 10, color: zendapp.colors.textSecondary, fontSize: 13 },
  empty: {
    alignItems: 'center',
    padding: 36,
    marginHorizontal: 16,
    marginTop: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    borderRadius: 16,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
  },
  emptyIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#F8F9FA', borderWidth: 1, borderColor: '#EAECF0', alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { marginTop: 12, fontSize: 15, fontWeight: '700', color: zendapp.colors.carbon },
  emptySub: { marginTop: 4, fontSize: 13, color: zendapp.colors.textSecondary, textAlign: 'center' },
  logoutSheet: { backgroundColor: '#FFFFFF', borderRadius: 16, padding: 20, paddingBottom: 24, borderWidth: 1, borderColor: '#EAECF0' },
  logoutHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: '#D0D5DD', alignSelf: 'center', marginBottom: 16 },
  logoutIcon: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#FEF2F2', alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginBottom: 12, borderWidth: 1, borderColor: '#FECACA' },
  logoutTitle: { fontSize: 17, fontWeight: '800', color: zendapp.colors.carbon, textAlign: 'center' },
  logoutSub: { fontSize: 13, color: zendapp.colors.textSecondary, textAlign: 'center', marginTop: 6, paddingHorizontal: 12 },
  logoutActions: { flexDirection: 'row', gap: 10, marginTop: 18 },
  logoutCancel: { flex: 1, height: 46, borderRadius: 10, backgroundColor: '#F2F4F7', alignItems: 'center', justifyContent: 'center' },
  logoutCancelText: { fontWeight: '600', color: zendapp.colors.carbon },
  logoutConfirm: { flex: 1, height: 46, borderRadius: 10, backgroundColor: zendapp.colors.primary, alignItems: 'center', justifyContent: 'center' },
  logoutConfirmText: { fontWeight: '700', color: '#FFFFFF' },
  fab: {
    position: 'absolute',
    right: 20,
    bottom: 24,
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: zendapp.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    ...Platform.select({
      ios: { shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 6 },
      android: { elevation: 0 },
    }),
  },
});
