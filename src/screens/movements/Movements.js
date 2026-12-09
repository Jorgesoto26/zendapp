import AppBackground from '../../components/AppBackground';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  BackHandler,
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  RefreshControl,
  Platform,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Icon from 'react-native-vector-icons/FontAwesome';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { getCajaActual } from '../../services/cajaService';
import {
  createCashMovement,
  updateCashMovement,
  listMovimientos,
  getMovimientosCountsByTipo,
  getCurrentLocationOrNull,
  getMovementAudits,
  cancelInvoiceSale,
} from '../../services/movementsService';
import { FormatMoneyDecimales, formatMoneyInput, parseMoneyToNumeric, Capitalize } from '../../utils/utilities';
import { getCurrencySymbol, getCurrencyDecimals } from '../../utils/currency';
import { apple } from '../../theme/appleTheme';
import { appAlert } from '../../components/AppAlert';
import { useAuth } from '../../context/AuthContext';
import { eventBus, EVENTS } from '../../utils/eventBus';
import { getDbConnection, getData } from '../../database/db';
import { supabase } from '../../lib/supabase';
import Toast from 'react-native-toast-message';
import ConceptPickerModal from '../../components/ConceptPickerModal';
import EvidencePreviewModal from '../../components/EvidencePreviewModal';
import PaymentReceiptModal from '../../components/PaymentReceiptModal';
import AnimatedSegmentedControl from '../../components/AnimatedSegmentedControl';
import { SkeletonItem } from '../../components/Skeleton';
import { pickImage } from '../../services/multimediaService';
import UserHeaderBadge from '../../components/UserHeaderBadge';
import BillingAlertBanner from '../../components/BillingAlertBanner';
import { useTranslation } from '../../i18n';
import SaleAuthModal from '../createClient/components/SaleAuthModal';

export default function MovementsScreen() {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const fabBottom = Math.max(insets.bottom, 10) + 80;
  const { profile, userId, isReadOnly } = useAuth();
  const { t } = useTranslation();
  const userCurrency = profile?.currency_code || 'COP';

  const PAGE_SIZE = 20;
  const [caja, setCaja] = useState(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [search, setSearch] = useState('');
  const [filterTipo, setFilterTipo] = useState('todos');
  const [countsByTipo, setCountsByTipo] = useState({ todos: 0, ingreso: 0, retiro: 0, gasto: 0, venta: 0, pago: 0 });

  // Modal Nuevo Movimiento
  const [modalVisible, setModalVisible] = useState(false);
  const [formTipo, setFormTipo] = useState('ingreso');
  const [formDesc, setFormDesc] = useState('');
  const [formMonto, setFormMonto] = useState('');
  const [selectedConcept, setSelectedConcept] = useState(null);
  const [formEvidenceUri, setFormEvidenceUri] = useState(null);
  const [conceptModalVisible, setConceptModalVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [gastoAuthModal, setGastoAuthModal] = useState({ visible: false, saleParams: null });
  const gastoAuthBypassRef = React.useRef(null);

  // Visor de Evidencia y Comprobante
  const [evidenceViewUri, setEvidenceViewUri] = useState(null);
  const [receiptModalVisible, setReceiptModalVisible] = useState(false);
  const [activeReceipt, setActiveReceipt] = useState(null);

  // Modal Edición Movimiento
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [editDesc, setEditDesc] = useState('');
  const [editMonto, setEditMonto] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Modal Auditoría / Trazabilidad (Requisito 6)
  const [auditModalVisible, setAuditModalVisible] = useState(false);
  const [auditItem, setAuditItem] = useState(null);
  const [auditList, setAuditList] = useState([]);
  const [auditLoading, setAuditLoading] = useState(false);

  // Permisos de administrador asignados al perfil del usuario
  const permiteBorrarVenta = !!profile?.permite_borrar_venta;
  const permiteModificarPagos = !!profile?.permite_modificar_pagos;

  const hasLoadedOnce = useRef(false);

  const load = useCallback(async (isRefresh = false) => {
    // Si ya cargó al menos una vez, no bloquear la UI con spinner grande
    if (!isRefresh && !hasLoadedOnce.current) {
      setLoading(true);
    }
    try {
      const actual = await getCajaActual();
      setCaja(actual);
      const movs = await listMovimientos({
        cajaId: actual?.id || null,
        limit: PAGE_SIZE,
        offset: 0,
        search: search.trim(),
        forceRemote: isRefresh,
      });
      setItems(movs || []);
      setHasMore((movs || []).length >= PAGE_SIZE);
      const counts = await getMovimientosCountsByTipo(actual?.id || null);
      setCountsByTipo(counts);
      hasLoadedOnce.current = true;
    } catch (e) {
      console.log('Movements load error:', e);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [search]);

  const onRefresh = () => {
    setRefreshing(true);
    load(true);
  };

  useFocusEffect(
    useCallback(() => {
      load(hasLoadedOnce.current);
    }, [load])
  );

  // Escuchar eventos en tiempo real
  useEffect(() => {
    const unsub1 = eventBus.on(EVENTS.CLIENT_CREATED, () => load(true));
    const unsub2 = eventBus.on(EVENTS.PAYMENT_REGISTERED, () => load(true));
    const unsub3 = eventBus.on(EVENTS.MOVEMENT_CHANGED, () => load(true));
    const unsub4 = eventBus.on(EVENTS.SYNC_COMPLETED, () => load(true));
    return () => {
      unsub1();
      unsub2();
      unsub3();
      unsub4();
    };
  }, [load]);

  useFocusEffect(
    React.useCallback(() => {
      const onBack = () => {
        navigation.navigate('Payments');
        return true;
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onBack);
      const beforeRemove = navigation.addListener('beforeRemove', (e) => {
        if (e.data.action.type === 'GO_BACK') {
          e.preventDefault();
          navigation.navigate('Payments');
        }
      });
      return () => {
        sub.remove();
        beforeRemove();
      };
    }, [navigation])
  );

  const handleSearch = async () => {
    try {
      setLoading(true);
      const data = await listMovimientos({ cajaId: caja?.id || null, limit: PAGE_SIZE, offset: 0, search });
      setItems(data || []);
      setHasMore((data || []).length >= PAGE_SIZE);
    } catch (e) {
      console.log('Movements search error:', e);
    } finally {
      setLoading(false);
    }
  };

  // Creación limpia: coordenadas en latitud/longitud sin ensuciar la descripción
  const handleCreate = async (bypassAuth = false) => {
    const isAuthorizedBypass = bypassAuth === true && gastoAuthBypassRef.current !== null;
    const monto = parseMoneyToNumeric(formMonto);
    if (!monto || monto <= 0) return appAlert('Error', 'Monto inválido');
    if (!formDesc.trim()) return appAlert('Error', 'Descripción requerida');
    if (!caja) return appAlert('Error', 'Debes tener una caja abierta');

    // Validar límite de gasto / retiro
    const userCurrency = profile?.currency_code || 'COP';
    const maxGasto = parseFloat(profile?.dinero_max_gasto) || 0;
    if ((formTipo === 'gasto' || formTipo === 'retiro') && maxGasto > 0 && monto > maxGasto && !isAuthorizedBypass) {
      setModalVisible(false);
      setGastoAuthModal({
        visible: true,
        saleParams: {
          tipoOperacion: 'gasto',
          vendedorId: userId,
          descripcion: selectedConcept?.nombre || formDesc.trim(),
          monto,
          maxVenta: maxGasto,
          currencyCode: userCurrency,
        },
      });
      return;
    }
    if (isAuthorizedBypass) {
      gastoAuthBypassRef.current = null;
    }
    setSaving(true);
    try {
      const loc = await getCurrentLocationOrNull();
      await createCashMovement({
        cajaId: caja.id,
        tipo: formTipo,
        descripcion: formDesc.trim(),
        monto,
        latitud: loc?.lat ?? null,
        longitud: loc?.lng ?? null,
        conceptoId: formTipo === 'gasto' ? (selectedConcept?.id || null) : null,
        conceptoNombre: formTipo === 'gasto' ? (selectedConcept?.nombre || null) : null,
        evidenciaPath: formTipo === 'gasto' ? (formEvidenceUri || null) : null,
      });

      setModalVisible(false);
      setFormDesc('');
      setFormMonto('');
      setFormTipo('ingreso');
      setSelectedConcept(null);
      setFormEvidenceUri(null);

      eventBus.emit(EVENTS.MOVEMENT_CHANGED);
      await load(true);
      Toast.show({
        text1: 'Movimiento registrado',
        text2: `${Capitalize(formTipo)} guardado exitosamente.`,
      });
    } catch (e) {
      appAlert('Error', e.message);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenPaymentReceiptForMovement = async (item) => {
    let orgData = { nombre: 'ZENDA', nit: '', logo: null };
    try {
      const db = await getDbConnection();
      const orgRows = await getData(db, 'SELECT * FROM organizaciones LIMIT 1');
      if (orgRows && orgRows.length > 0) {
        orgData = {
          nombre: orgRows[0].nombre || 'ZENDA',
          nit: orgRows[0].nit || '',
          logo: orgRows[0].logo_path || null,
        };
      }
    } catch { }

    const monto = Number(item.monto != null ? item.monto : item.valor) || 0;
    const fId = item.idFactura || null;
    const cliName = item.cliente_nombre || (item.descripcion ? item.descripcion.replace(/^Pago:\s*/i, '') : 'Cliente');

    setActiveReceipt({
      id: item.id,
      idFactura: fId,
      clienteNombre: cliName,
      clienteDoc: '',
      fecha: item.fecha || item.horaDispositivo || new Date().toISOString(),
      valor: monto,
      saldoRestante: null,
      vendedorNombre: profile?.nombre ? `${profile.nombre} ${profile.apellidos || ''}`.trim() : 'Vendedor',
      orgNombre: orgData.nombre,
      orgNit: orgData.nit,
      orgLogo: orgData.logo,
      metodo: 'Efectivo',
      isPendingSync: item.estadoMovil === 'actualizado',
    });
    setReceiptModalVisible(true);
  };

  // Abrir modal de edición con validación de sincronización (Requisito 3.1)
  const handleOpenEdit = (item) => {
    if (isReadOnly) {
      return appAlert('Modo Solo Lectura', 'No es posible editar movimientos en modo solo lectura por pago de suscripción pendiente.');
    }
    const isPendingSync =
      item.estadoMovil === 'actualizado' ||
      item.estadoMovil === 'enviando' ||
      (typeof item.id === 'number' && item.id < 0) ||
      (typeof item.id === 'string' && (item.id.startsWith('-') || item.id.startsWith('temp-')));

    if (isPendingSync) {
      return appAlert(
        'Movimiento pendiente',
        'Solo se pueden editar movimientos que ya hayan sido sincronizados con el servidor. Sincroniza antes de editar.'
      );
    }

    let cleanDesc = item.descripcion || '';
    cleanDesc = cleanDesc.replace(/\s*\[-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?\]\s*$/, '').trim();
    setEditingItem(item);
    setEditDesc(cleanDesc);
    const currMonto = item.monto != null ? item.monto : item.valor;
    setEditMonto(formatMoneyInput(String(currMonto != null ? currMonto : '')));
    setEditModalVisible(true);
  };

  // Abrir modal de auditoría / trazabilidad (Requisito 6)
  const handleOpenAudit = async (item) => {
    setAuditItem(item);
    setAuditModalVisible(true);
    setAuditLoading(true);
    try {
      const audits = await getMovementAudits(item.id);
      setAuditList(audits || []);
    } catch (e) {
      console.log('Error cargando auditoría:', e);
      setAuditList([]);
    } finally {
      setAuditLoading(false);
    }
  };

  // Guardar edición offline/online respetando permisos y límites (Requisitos 3.3, 3.4, 3.5)
  const handleSaveEdit = async () => {
    if (!editingItem) return;
    const monto = parseMoneyToNumeric(editMonto);
    if (monto === null || monto === undefined || isNaN(monto) || monto < 0) {
      return appAlert('Error', 'Monto inválido');
    }

    if (editingItem.tipo === 'gasto' && monto <= 0) {
      return appAlert('Error', 'El monto de un gasto debe ser mayor que 0');
    }

    const maxGasto = parseFloat(profile?.dinero_max_gasto) || 0;
    if (editingItem.tipo === 'gasto' && maxGasto > 0 && monto > maxGasto) {
      return appAlert(
        'Límite de gasto excedido',
        `El monto (${FormatMoneyDecimales(monto)}) excede tu límite máximo permitido por gasto (${FormatMoneyDecimales(maxGasto)}).`
      );
    }

    const isPagoNoPago = editingItem?.tipo === 'pago' && parseMoneyToNumeric(editMonto) === 0;

    setSavingEdit(true);
    try {
      await updateCashMovement({
        id: editingItem.id,
        monto,
        cajaId: caja?.id,
        profile,
        motivo: isPagoNoPago ? 'Cambio a No Pago' : 'Edición de movimiento',
      });

      setEditModalVisible(false);
      setEditingItem(null);
      setEditDesc('');
      setEditMonto('');

      eventBus.emit(EVENTS.MOVEMENT_CHANGED);
      await load(true);
      Toast.show({
        text1: isPagoNoPago ? 'Pago convertido a No Pago' : 'Movimiento actualizado',
        text2: 'Cambios guardados correctamente.',
      });
    } catch (e) {
      appAlert('No se pudo actualizar', e.message);
    } finally {
      setSavingEdit(false);
    }
  };

  // Reversión / Anulación de Venta según permisos (Requisito 4)
  const handleDeleteVenta = async (item) => {
    if (isReadOnly) {
      return appAlert('Modo Solo Lectura', 'No es posible anular ventas en modo solo lectura por pago de suscripción pendiente.');
    }
    if (!permiteBorrarVenta) {
      return appAlert('Permiso denegado', 'No tienes autorización para eliminar o anular ventas.');
    }

    let idFactura = item.idFactura || null;
    if (!idFactura && item.descripcion) {
      const match = item.descripcion.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      if (match) idFactura = match[0];
    }

    const db = await getDbConnection();
    if (idFactura) {
      const pagos = await getData(db, `SELECT COUNT(*) as c FROM pagos WHERE idFactura = ?`, [idFactura]);
      if (pagos?.[0]?.c > 0) {
        return appAlert('Operación rechazada', 'Esta venta ya tiene pagos o abonos registrados. No puede ser anulada.');
      }
    }

    Alert.alert(
      'Anular Venta',
      `¿Estás seguro de anular esta venta de ${FormatMoneyDecimales(item.monto)}?\n\nSe cancelará el crédito asociado y se reintegrará el dinero a la caja.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Anular Venta',
          style: 'destructive',
          onPress: async () => {
            try {
              const monto = Number(item.monto || 0);

              // 1. Si no es temporal, ejecutar RPC remota con validación estricta de permisos
              if (idFactura && !String(idFactura).startsWith('-')) {
                try {
                  await cancelInvoiceSale(idFactura, 'Anulación solicitada por vendedor');
                } catch (eRemote) {
                  console.log('Error cancelInvoiceSale:', eRemote);
                  return appAlert('Error', eRemote.message || 'No se pudo anular la venta en el servidor');
                }
              }

              // 2. Revertir saldo de caja local
              if (caja?.id && monto > 0) {
                await db.executeSql(
                  `UPDATE cajas SET saldo_final = COALESCE(saldo_final, saldo_inicial, 0) + ? WHERE id = ?`,
                  [monto, caja.id]
                );
              }

              // 3. Marcar factura como cancelada localmente
              if (idFactura) {
                await db.executeSql(`UPDATE facturas SET estado = 'cancel', saldo = 0 WHERE id = ?`, [idFactura]);
                await db.executeSql(`DELETE FROM ventas_pendientes WHERE temp_id = ?`, [idFactura]);
              }

              // 4. Eliminar movimiento de venta local
              await db.executeSql(`DELETE FROM movimientos WHERE id = ?`, [item.id]);

              eventBus.emit(EVENTS.MOVEMENT_CHANGED);
              await load(true);
              Toast.show({
                text1: 'Venta anulada',
                text2: `Se reversaron ${FormatMoneyDecimales(monto)} a tu caja.`,
              });
            } catch (err) {
              console.log('Error anulando venta:', err);
              appAlert('Error', 'No se pudo anular la venta.');
            }
          },
        },
      ]
    );
  };

  // Reversión de Pago según permisos
  const handleRevertPago = async (item) => {
    if (isReadOnly) {
      return appAlert('Modo Solo Lectura', 'No es posible revertir pagos en modo solo lectura por pago de suscripción pendiente.');
    }
    if (!permiteModificarPagos) {
      return appAlert('Permiso denegado', 'No tienes autorización para modificar o revertir pagos.');
    }

    Alert.alert(
      'Revertir Pago',
      `¿Deseas revertir este pago de ${FormatMoneyDecimales(item.monto)}?\n\nEl valor se volverá a sumar a la deuda del cliente y se restará del saldo de tu caja.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Revertir Pago',
          style: 'destructive',
          onPress: async () => {
            try {
              const db = await getDbConnection();
              const monto = Number(item.monto || 0);

              let idFactura = item.idFactura || null;
              if (!idFactura && item.descripcion) {
                const match = item.descripcion.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
                if (match) idFactura = match[0];
              }

              if (caja?.id && monto > 0) {
                await db.executeSql(
                  `UPDATE cajas SET saldo_final = COALESCE(saldo_final, saldo_inicial, 0) - ? WHERE id = ?`,
                  [monto, caja.id]
                );
              }

              if (idFactura) {
                await db.executeSql(
                  `UPDATE facturas SET saldo = saldo + ?, cuotasPagas = MAX(0, cuotasPagas - 1) WHERE id = ?`,
                  [monto, idFactura]
                );
              }

              await db.executeSql(`DELETE FROM pagos WHERE id = ?`, [item.id]);
              await db.executeSql(`DELETE FROM movimientos WHERE id = ?`, [item.id]);

              eventBus.emit(EVENTS.MOVEMENT_CHANGED);
              await load(true);
              Toast.show({
                text1: 'Pago revertido',
                text2: `Se actualizó el saldo del cliente y se ajustó la caja.`,
              });
            } catch (err) {
              console.log('Error revirtiendo pago:', err);
              appAlert('Error', 'No se pudo revertir el pago.');
            }
          },
        },
      ]
    );
  };

  const filtered = items.filter(i => filterTipo === 'todos' || i.tipo === filterTipo);

  // Renderizador de cada movimiento
  const Row = ({ item }) => {
    const isIngreso = item.tipo === 'ingreso' || item.tipo === 'pago';
    const isVenta = item.tipo === 'venta';
    const isPago = item.tipo === 'pago';
    const color = isIngreso ? apple.colors.success : isVenta ? apple.colors.warning : apple.colors.danger;

    // Estado de sincronización
    const isPendingSync =
      item.estadoMovil === 'actualizado' ||
      item.estadoMovil === 'enviando' ||
      (typeof item.id === 'number' && item.id < 0) ||
      (typeof item.id === 'string' && (item.id.startsWith('-') || item.id.startsWith('temp-')));

    // Formatear descripción amigable sin coordenadas ni UUID sueltos
    let displayDesc = item.descripcion || 'Sin descripción';
    // Limpiar coordenadas históricas entre corchetes
    displayDesc = displayDesc.replace(/\s*\[-?\d+(?:\.\d+)?,\s*-?\d+(?:\.\d+)?\]\s*$/, '').trim();

    if (item.cliente_nombre) {
      if (isPago) displayDesc = `Pago: ${item.cliente_nombre}`;
      else if (isVenta) displayDesc = `Venta: ${item.cliente_nombre}`;
      else if (item.tipo === 'nopago') displayDesc = `No pago: ${item.cliente_nombre}`;
    } else {
      displayDesc = displayDesc.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig, 'Crédito');
      if (displayDesc.toLowerCase().startsWith('pago factura')) displayDesc = 'Pago de crédito';
      if (displayDesc.toLowerCase().startsWith('venta factura')) displayDesc = 'Venta de crédito';
    }

    // REGLA 3.2: PROHIBIDO EDITAR INGRESO Y RETIRO. Solo gasto, y pago/nopago si tiene permiso
    const canEditGasto = item.tipo === 'gasto';
    const canEditPago = (item.tipo === 'pago' || item.tipo === 'nopago') && permiteModificarPagos;
    const canEdit = canEditGasto || canEditPago;

    return (
      <View style={styles.row}>
        {/* Badge tipo */}
        <View style={[styles.badge, { backgroundColor: color + '15' }]}>
          <Icon name={isIngreso ? 'arrow-down' : 'arrow-up'} size={12} color={color} />
        </View>

        {/* Informacion central */}
        <View style={{ flex: 1 }}>
          <View style={styles.rowTopLine}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
              <Text style={styles.rowTitle}>
                {item.tipo.toUpperCase()} • {FormatMoneyDecimales(item.monto != null ? item.monto : item.valor)}
              </Text>
              {item.concepto_nombre ? (
                <View style={styles.conceptTag}>
                  <Text style={styles.conceptTagText}>{item.concepto_nombre}</Text>
                </View>
              ) : null}
            </View>
            {/* Pill indicador de sincronizacion */}
            <View style={[styles.syncPill, isPendingSync ? styles.syncPillPending : styles.syncPillOk]}>
              <Icon
                name={isPendingSync ? 'cloud-upload' : 'check'}
                size={9}
                color={isPendingSync ? '#B45309' : '#047857'}
              />
              <Text style={[styles.syncPillText, isPendingSync ? styles.syncPillTextPending : styles.syncPillTextOk]}>
                {isPendingSync ? 'Pendiente' : 'Sincronizado'}
              </Text>
            </View>
          </View>

          <Text style={styles.rowSub} numberOfLines={2}>{displayDesc}</Text>
          <Text style={styles.rowDate}>{new Date(item.fecha || Date.now()).toLocaleString()}</Text>
        </View>

        {/* Acciones */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {/* Botón de Evidencia si tiene foto adjunta */}
          {item.evidencia_path ? (
            <TouchableOpacity
              style={styles.actionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => setEvidenceViewUri(item.evidencia_path)}
            >
              <Icon name="camera" size={13} color={apple.colors.blue} />
            </TouchableOpacity>
          ) : null}

          {/* Botón de Comprobante si es movimiento de pago */}
          {isPago && (
            <TouchableOpacity
              style={styles.actionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => handleOpenPaymentReceiptForMovement(item)}
            >
              <Icon name="file-text-o" size={13} color={apple.colors.label} />
            </TouchableOpacity>
          )}

          {/* Botón de Auditoría / Historial de Cambios (Requisito 6) */}
          <TouchableOpacity
            style={styles.actionBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            onPress={() => handleOpenAudit(item)}
          >
            <Icon name="history" size={13} color={apple.colors.secondaryLabel} />
          </TouchableOpacity>

          {/* Botón de Edición (Solo para gasto, pago y nopago; no ingreso ni retiro) */}
          {canEdit && (
            <TouchableOpacity
              style={styles.actionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => handleOpenEdit(item)}
            >
              <Icon name="pencil" size={14} color={apple.colors.blue} />
            </TouchableOpacity>
          )}

          {isVenta && permiteBorrarVenta && (
            <TouchableOpacity
              style={styles.actionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => handleDeleteVenta(item)}
            >
              <Icon name="trash-o" size={16} color={apple.colors.danger} />
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  if (loading && items.length === 0) {
    return (
      <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
        <AppBackground />
        <View style={styles.header}>
          <Text style={styles.headerTitle}>{t('movements.title')}</Text>
          <UserHeaderBadge style={{ marginTop: 2, marginBottom: 1 }} />
          <Text style={styles.headerSub}>
            {caja ? `${t('movements.active_caja')} ${String(caja.id || '').slice(0, 8)}...` : t('movements.no_open_caja')}
          </Text>
        </View>
        <View style={{ padding: 16 }}>
          {[1, 2, 3, 4, 5].map((k) => (
            <View key={k} style={[styles.card, { padding: 14, marginBottom: 8 }]}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <SkeletonItem width={36} height={36} borderRadius={18} />
                  <View>
                    <SkeletonItem width={120} height={14} borderRadius={4} style={{ marginBottom: 6 }} />
                    <SkeletonItem width={80} height={10} borderRadius={3} />
                  </View>
                </View>
                <SkeletonItem width={70} height={16} borderRadius={4} />
              </View>
            </View>
          ))}
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <AppBackground />
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{t('movements.title')}</Text>
        <UserHeaderBadge style={{ marginTop: 2, marginBottom: 1 }} />
        <Text style={styles.headerSub}>
          {caja ? `${t('movements.active_caja')} ${String(caja.id || '').slice(0, 8)}...` : t('movements.no_open_caja')}
        </Text>
      </View>

      <BillingAlertBanner />

      {/* Controles y Filtros */}
      <View style={styles.controls}>
        <View style={styles.searchRow}>
          <View style={styles.searchWrap}>
            <Icon name="search" size={13} color={apple.colors.tertiaryLabel} />
            <TextInput
              style={styles.searchInput}
              placeholder={t('movements.search_placeholder')}
              placeholderTextColor={apple.colors.tertiaryLabel}
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={handleSearch}
            />
          </View>
          <TouchableOpacity style={styles.searchBtn} onPress={handleSearch}>
            <Icon name="arrow-right" size={14} color="#fff" />
          </TouchableOpacity>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginTop: 10 }}>
          {['todos', 'ingreso', 'retiro', 'gasto', 'venta', 'pago'].map(tipoKey => (
            <TouchableOpacity
              key={tipoKey}
              onPress={() => setFilterTipo(tipoKey)}
              style={[styles.chip, filterTipo === tipoKey && styles.chipActive]}
            >
              <Text style={[styles.chipText, filterTipo === tipoKey && styles.chipTextActive]}>
                {tipoKey} ({countsByTipo[tipoKey] || 0})
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      </View>

      {/* Lista de Movimientos */}
      <FlatList
        data={filtered}
        keyExtractor={i => String(i.id)}
        renderItem={Row}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={apple.colors.blue} />
        }
        onEndReached={() => {
          if (loadingMore || !hasMore || loading) return;
          setLoadingMore(true);
          listMovimientos({
            cajaId: caja?.id || null,
            limit: PAGE_SIZE,
            offset: items.length,
            search: search.trim(),
            forceRemote: false,
          })
            .then((more) => {
              const list = more || [];
              setHasMore(list.length >= PAGE_SIZE);
              if (list.length > 0) {
                setItems((prev) => {
                  const seen = new Set(prev.map((p) => String(p.id)));
                  const next = list.filter((m) => !seen.has(String(m.id)));
                  return next.length > 0 ? [...prev, ...next] : prev;
                });
              }
            })
            .catch((err) => console.log('Movements loadMore error:', err))
            .finally(() => setLoadingMore(false));
        }}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          loadingMore ? (
            <ActivityIndicator size="small" color={apple.colors.blue} style={{ marginVertical: 16 }} />
          ) : null
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Icon name="inbox" size={32} color={apple.colors.tertiaryLabel} />
            <Text style={styles.emptyTitle}>Sin movimientos</Text>
            <Text style={styles.emptySub}>No se encontraron registros para este filtro.</Text>
          </View>
        }
        contentContainerStyle={{ paddingBottom: fabBottom + 70 }}
      />

      {/* FAB para registrar nuevo movimiento manual */}
      <TouchableOpacity
        style={[styles.fab, { bottom: fabBottom }, !caja && { backgroundColor: apple.colors.tertiaryLabel }]}
        onPress={() => {
          if (isReadOnly) {
            return appAlert('Modo Solo Lectura', 'No es posible registrar nuevos movimientos en modo solo lectura por pago de suscripción pendiente.');
          }
          caja?.estado === 'abierta'
            ? setModalVisible(true)
            : appAlert('Caja requerida', 'Debes tener una caja abierta para registrar ingresos, retiros o gastos.');
        }}
      >
        <Icon name="plus" size={18} color="#fff" />
      </TouchableOpacity>

      {/* Modal de Nuevo Movimiento */}
      <Modal
        visible={modalVisible}
        animationType="fade"
        transparent
        onRequestClose={() => setModalVisible(false)}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setModalVisible(false)}
          style={styles.modalOverlay}
        >
          <TouchableOpacity
            activeOpacity={1}
            onPress={(e) => e.stopPropagation?.()}
            style={styles.modalCard}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Nuevo movimiento</Text>
              <TouchableOpacity
                onPress={() => setModalVisible(false)}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                style={styles.modalCloseBtn}
              >
                <Icon name="times" size={18} color={apple.colors.secondaryLabel} />
              </TouchableOpacity>
            </View>

            {/* Selector de Tipo */}
            <Text style={styles.label}>Tipo de movimiento</Text>
            <AnimatedSegmentedControl
              options={[
                { key: 'ingreso', label: t('movements.income') },
                { key: 'retiro', label: t('movements.withdrawal') },
                { key: 'gasto', label: t('movements.expense') },
              ]}
              selectedKey={formTipo}
              onChange={(t) => setFormTipo(t)}
            />
            <Text style={styles.hint}>Ventas y pagos se registran automáticamente en sus secciones.</Text>

            {/* Selector de Concepto y Evidencia Fotográfica (Solo para Gastos) */}
            {formTipo === 'gasto' && (
              <View style={styles.gastoExtrasSection}>
                <Text style={styles.label}>Concepto de gasto</Text>
                <TouchableOpacity
                  style={styles.conceptSelectBtn}
                  onPress={() => setConceptModalVisible(true)}
                  activeOpacity={0.8}
                >
                  <Icon name="tag" size={13} color={selectedConcept ? apple.colors.blue : apple.colors.secondaryLabel} />
                  <Text style={[styles.conceptSelectText, selectedConcept && { color: apple.colors.label, fontWeight: '700' }]}>
                    {selectedConcept ? selectedConcept.nombre : 'Seleccionar concepto (opcional)'}
                  </Text>
                  <Icon name="chevron-right" size={12} color={apple.colors.tertiaryLabel} />
                </TouchableOpacity>

                <Text style={styles.label}>Evidencia / Comprobante (foto)</Text>
                {formEvidenceUri ? (
                  <View style={styles.evidenceThumbnailCard}>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                      onPress={() => setEvidenceViewUri(formEvidenceUri)}
                    >
                      <Icon name="file-image-o" size={16} color={apple.colors.blue} />
                      <Text style={styles.evidenceAttachedText} numberOfLines={1}>Evidencia adjunta</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setFormEvidenceUri(null)}
                      style={styles.evidenceRemoveBtn}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    >
                      <Icon name="times" size={14} color={apple.colors.danger} />
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={styles.evidencePickerRow}>
                    <TouchableOpacity
                      style={styles.evidencePickerBtn}
                      onPress={async () => {
                        const res = await pickImage('camera', 'EXPENSE_RECEIPT');
                        if (res?.localUri) {
                          setFormEvidenceUri(res.localUri);
                        }
                      }}
                    >
                      <Icon name="camera" size={14} color={apple.colors.blue} />
                      <Text style={styles.evidencePickerText}>Tomar foto</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.evidencePickerBtn}
                      onPress={async () => {
                        const res = await pickImage('gallery', 'EXPENSE_RECEIPT');
                        if (res?.localUri) {
                          setFormEvidenceUri(res.localUri);
                        }
                      }}
                    >
                      <Icon name="image" size={14} color={apple.colors.blue} />
                      <Text style={styles.evidencePickerText}>Galería</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            {/* Inputs */}
            <Text style={styles.label}>Descripción *</Text>
            <TextInput
              style={styles.input}
              value={formDesc}
              onChangeText={setFormDesc}
              placeholder="Ej. Transporte, consignación, almuerzo"
              placeholderTextColor={apple.colors.tertiaryLabel}
            />

            <Text style={styles.label}>Monto *</Text>
            <TextInput
              style={styles.input}
              value={formMonto}
              onChangeText={t => setFormMonto(formatMoneyInput(t, userCurrency))}
              onBlur={() => {
                if (formMonto) {
                  setFormMonto(formatMoneyInput(formMonto, userCurrency, { forceDecimals: true }));
                }
              }}
              keyboardType="numeric"
              placeholder={`${getCurrencySymbol(userCurrency)} ${getCurrencyDecimals(userCurrency) > 0 ? '0.00' : '0'}`}
              placeholderTextColor={apple.colors.tertiaryLabel}
            />

            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setModalVisible(false)}>
                <Text style={styles.cancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveBtn} onPress={handleCreate} disabled={saving}>
                {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.saveText}>Guardar</Text>}
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Modal de Edición de Movimiento (Requisitos 3.3, 3.4, 3.5) */}
      <Modal
        visible={editModalVisible}
        animationType="fade"
        transparent
        onRequestClose={() => setEditModalVisible(false)}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setEditModalVisible(false)}
          style={styles.modalOverlay}
        >
          <TouchableOpacity
            activeOpacity={1}
            onPress={(e) => e.stopPropagation?.()}
            style={styles.modalCard}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                Editar {editingItem ? Capitalize(editingItem.tipo) : 'Movimiento'}
              </Text>
              <TouchableOpacity
                onPress={() => setEditModalVisible(false)}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                style={styles.modalCloseBtn}
              >
                <Icon name="times" size={18} color={apple.colors.secondaryLabel} />
              </TouchableOpacity>
            </View>

            {/* Información del movimiento (Solo lectura - Requisito 3.5) */}
            <View style={styles.readOnlyCard}>
              <Text style={styles.readOnlyLabel}>DETALLE DEL MOVIMIENTO</Text>
              <Text style={styles.readOnlyText} numberOfLines={2}>
                {editDesc || editingItem?.descripcion || 'Sin descripción'}
              </Text>
              {editingItem?.tipo === 'gasto' && Number(profile?.dinero_max_gasto || 0) > 0 && (
                <Text style={styles.readOnlyHint}>
                  Límite máximo por gasto: {FormatMoneyDecimales(profile.dinero_max_gasto)}
                </Text>
              )}
              {editingItem?.tipo === 'pago' && (
                <Text style={styles.readOnlyHint}>
                  Si borras el monto o ingresas $0, este pago se convertirá en No Pago.
                </Text>
              )}
              {editingItem?.tipo === 'nopago' && (
                <Text style={styles.readOnlyHint}>
                  Ingresa un monto mayor a $0 para registrarlo como Pago.
                </Text>
              )}
            </View>

            {/* Input de Monto Únicamente */}
            <Text style={styles.label}>Nuevo Monto *</Text>
            <TextInput
              style={styles.input}
              value={editMonto}
              onChangeText={t => setEditMonto(formatMoneyInput(t, userCurrency))}
              onBlur={() => {
                if (editMonto) {
                  setEditMonto(formatMoneyInput(editMonto, userCurrency, { forceDecimals: true }));
                }
              }}
              keyboardType="numeric"
              placeholder={`${getCurrencySymbol(userCurrency)} ${getCurrencyDecimals(userCurrency) > 0 ? '0.00' : '0'}`}
              placeholderTextColor={apple.colors.tertiaryLabel}
            />

            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setEditModalVisible(false)}>
                <Text style={styles.cancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.saveBtn,
                  editingItem?.tipo === 'pago' && parseMoneyToNumeric(editMonto) === 0 && { backgroundColor: apple.colors.danger }
                ]}
                onPress={handleSaveEdit}
                disabled={savingEdit}
              >
                {savingEdit ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.saveText}>
                    {editingItem?.tipo === 'pago' && parseMoneyToNumeric(editMonto) === 0 ? 'No Pago' : 'Actualizar'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Modal de Auditoría / Historial de Cambios (Requisito 6) */}
      <Modal
        visible={auditModalVisible}
        animationType="fade"
        transparent
        onRequestClose={() => setAuditModalVisible(false)}
      >
        <TouchableOpacity
          activeOpacity={1}
          onPress={() => setAuditModalVisible(false)}
          style={styles.modalOverlay}
        >
          <TouchableOpacity
            activeOpacity={1}
            onPress={(e) => e.stopPropagation?.()}
            style={[styles.modalCard, { maxHeight: '80%' }]}
          >
            <View style={styles.modalHeader}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Icon name="history" size={16} color={apple.colors.blue} />
                <Text style={styles.modalTitle}>Historial de Cambios</Text>
              </View>
              <TouchableOpacity
                onPress={() => setAuditModalVisible(false)}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                style={styles.modalCloseBtn}
              >
                <Icon name="times" size={18} color={apple.colors.secondaryLabel} />
              </TouchableOpacity>
            </View>

            {auditItem && (
              <View style={[styles.readOnlyCard, { marginBottom: 12 }]}>
                <Text style={styles.readOnlyLabel}>MOVIMIENTO SELECCIONADO</Text>
                <Text style={styles.readOnlyText} numberOfLines={1}>
                  {Capitalize(auditItem.tipo)} • {FormatMoneyDecimales(auditItem.monto != null ? auditItem.monto : auditItem.valor)}
                </Text>
                <Text style={styles.readOnlyHint} numberOfLines={1}>
                  {auditItem.descripcion || 'Sin descripción'}
                </Text>
              </View>
            )}

            {auditLoading ? (
              <View style={{ padding: 30, alignItems: 'center' }}>
                <ActivityIndicator size="small" color={apple.colors.blue} />
                <Text style={{ marginTop: 8, fontSize: 13, color: apple.colors.secondaryLabel }}>Cargando auditoría...</Text>
              </View>
            ) : auditList.length === 0 ? (
              <View style={{ padding: 30, alignItems: 'center' }}>
                <Icon name="check-circle" size={28} color={apple.colors.tertiaryLabel} />
                <Text style={{ marginTop: 8, fontSize: 14, fontWeight: '600', color: apple.colors.secondaryLabel }}>
                  Sin modificaciones
                </Text>
                <Text style={{ marginTop: 2, fontSize: 12, color: apple.colors.tertiaryLabel, textAlign: 'center' }}>
                  Este movimiento conserva su estado original desde su registro.
                </Text>
              </View>
            ) : (
              <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 10 }}>
                {auditList.map((aud, idx) => (
                  <View key={String(aud.id || idx)} style={styles.auditRow}>
                    <View style={styles.auditRowHeader}>
                      <Text style={styles.auditUser}>
                        {aud.user_nombre || 'Usuario'} • {aud.origen || 'app_movil'}
                      </Text>
                      <Text style={styles.auditDate}>
                        {new Date(aud.created_at || aud.fecha || Date.now()).toLocaleString()}
                      </Text>
                    </View>
                    <View style={styles.auditChangeRow}>
                      <View style={styles.auditChangeBox}>
                        <Text style={styles.auditChangeLabel}>ANTERIOR</Text>
                        <Text style={styles.auditChangeVal}>
                          {Capitalize(aud.tipo_anterior || '—')} • {FormatMoneyDecimales(aud.monto_anterior || 0)}
                        </Text>
                      </View>
                      <Icon name="arrow-right" size={12} color={apple.colors.secondaryLabel} />
                      <View style={styles.auditChangeBox}>
                        <Text style={styles.auditChangeLabel}>NUEVO</Text>
                        <Text style={[styles.auditChangeVal, { color: apple.colors.blue }]}>
                          {Capitalize(aud.tipo_nuevo || '—')} • {FormatMoneyDecimales(aud.monto_nuevo || 0)}
                        </Text>
                      </View>
                    </View>
                    {aud.motivo ? (
                      <Text style={styles.auditMotivo}>Motivo: {aud.motivo}</Text>
                    ) : null}
                  </View>
                ))}
              </ScrollView>
            )}

            <TouchableOpacity
              style={[styles.saveBtn, { marginTop: 12, backgroundColor: apple.colors.fill }]}
              onPress={() => setAuditModalVisible(false)}
            >
              <Text style={[styles.saveText, { color: apple.colors.label }]}>Cerrar</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Selector de Concepto de Gasto */}
      <ConceptPickerModal
        visible={conceptModalVisible}
        onClose={() => setConceptModalVisible(false)}
        selectedId={selectedConcept?.id}
        onSelect={(concept) => {
          setSelectedConcept(concept);
          if (!formDesc) {
            setFormDesc(concept.nombre);
          }
        }}
      />

      {/* Visor de Evidencia Multimedia */}
      <EvidencePreviewModal
        visible={!!evidenceViewUri}
        onClose={() => setEvidenceViewUri(null)}
        readOnly={true}
        initialUri={evidenceViewUri}
        title="Evidencia del Movimiento"
      />

      {/* Comprobante de Pago */}
      <PaymentReceiptModal
        visible={receiptModalVisible}
        onClose={() => setReceiptModalVisible(false)}
        receiptData={activeReceipt}
      />

      <SaleAuthModal
        visible={gastoAuthModal.visible}
        saleParams={gastoAuthModal.saleParams}
        onClose={() => {
          setGastoAuthModal({ visible: false, saleParams: null });
          setModalVisible(true);
        }}
        onAuthorized={(authData) => {
          gastoAuthBypassRef.current = authData;
          setGastoAuthModal({ visible: false, saleParams: null });
          handleCreate(true);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: {
    backgroundColor: 'rgba(255, 255, 255, 0.90)',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderColor: 'rgba(234, 236, 240, 0.8)',
  },
  headerTitle: { fontSize: 26, fontWeight: '800', color: apple.colors.label, letterSpacing: -0.6 },
  headerSub: { fontSize: 12, color: apple.colors.secondaryLabel, marginTop: 1, fontWeight: '500' },
  controls: {
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    margin: 16,
    marginBottom: 10,
    padding: 12,
    borderRadius: apple.radius.l,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
  },
  searchRow: { flexDirection: 'row', gap: 8 },
  searchWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(232, 236, 242, 0.75)',
    borderRadius: apple.radius.s,
    borderWidth: 1,
    borderColor: 'rgba(216, 220, 228, 0.8)',
    paddingHorizontal: 12,
    height: 40,
  },
  searchInput: { flex: 1, fontSize: 14, color: apple.colors.label },
  searchBtn: {
    backgroundColor: apple.colors.blue,
    width: 40,
    height: 40,
    borderRadius: apple.radius.s,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(216, 220, 228, 0.8)',
  },
  chipActive: { backgroundColor: apple.colors.blue, borderColor: apple.colors.blue },
  chipText: { fontSize: 12, fontWeight: '600', color: apple.colors.secondaryLabel, textTransform: 'capitalize' },
  chipTextActive: { color: '#fff' },

  row: {
    flexDirection: 'row',
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    marginHorizontal: 16,
    marginTop: 8,
    padding: 14,
    borderRadius: apple.radius.m,
    gap: 12,
    alignItems: 'center',
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
  },
  badge: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  rowTopLine: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rowTitle: { fontSize: 13, fontWeight: '700', color: apple.colors.label },
  rowSub: { fontSize: 13, color: apple.colors.secondaryLabel, marginTop: 3, fontWeight: '500' },
  rowDate: { fontSize: 11, color: apple.colors.tertiaryLabel, marginTop: 4 },

  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  syncPillOk: { backgroundColor: '#ECFDF5' },
  syncPillPending: { backgroundColor: '#FEF3C7' },
  syncPillText: { fontSize: 10, fontWeight: '700' },
  syncPillTextOk: { color: '#047857' },
  syncPillTextPending: { color: '#B45309' },

  actionBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: apple.colors.fill,
    alignItems: 'center',
    justifyContent: 'center',
  },

  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 36,
    paddingHorizontal: 20,
    marginHorizontal: 16,
    marginTop: 24,
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    borderRadius: apple.radius.l,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', color: apple.colors.label, marginTop: 10 },
  emptySub: { fontSize: 13, color: apple.colors.tertiaryLabel, marginTop: 4, textAlign: 'center' },

  fab: {
    position: 'absolute',
    right: 20,
    bottom: 24,
    backgroundColor: '#EE272D',
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#B91C1C',
    ...Platform.select({
      ios: {
        shadowColor: '#EE272D',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.4,
        shadowRadius: 10,
      },
      android: {
        elevation: 0,
      },
      default: {
        elevation: 0,
      },
    }),
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  readOnlyCard: {
    backgroundColor: apple.colors.fill,
    borderRadius: apple.radius.m,
    padding: 12,
    marginBottom: 14,
  },
  readOnlyLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: apple.colors.secondaryLabel,
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  readOnlyText: {
    fontSize: 14,
    fontWeight: '600',
    color: apple.colors.label,
  },
  readOnlyHint: {
    fontSize: 11,
    color: apple.colors.blue,
    marginTop: 4,
  },
  auditRow: {
    backgroundColor: apple.colors.fill,
    borderRadius: apple.radius.m,
    padding: 12,
    marginBottom: 8,
  },
  auditRowHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  auditUser: {
    fontSize: 11,
    fontWeight: '700',
    color: apple.colors.label,
  },
  auditDate: {
    fontSize: 10,
    color: apple.colors.tertiaryLabel,
  },
  auditChangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 4,
  },
  auditChangeBox: {
    flex: 1,
    backgroundColor: apple.colors.card,
    padding: 8,
    borderRadius: 6,
  },
  auditChangeLabel: {
    fontSize: 9,
    fontWeight: '700',
    color: apple.colors.secondaryLabel,
  },
  auditChangeVal: {
    fontSize: 12,
    fontWeight: '700',
    color: apple.colors.label,
    marginTop: 2,
  },
  auditMotivo: {
    fontSize: 11,
    color: apple.colors.secondaryLabel,
    fontStyle: 'italic',
    marginTop: 6,
  },
  modalCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 20,
    padding: 22,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#EAECF0',
    ...Platform.select({
      ios: {
        shadowColor: '#101828',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.15,
        shadowRadius: 10,
      },
      android: {
        elevation: 0,
      },
      default: {
        elevation: 0,
      },
    }),
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  modalTitle: { fontSize: 18, fontWeight: '700', color: apple.colors.label },
  modalCloseBtn: { padding: 4 },
  label: {
    fontSize: 12,
    fontWeight: '600',
    color: apple.colors.secondaryLabel,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
    marginTop: 10,
    marginBottom: 6,
  },
  tipoRow: { flexDirection: 'row', gap: 8 },
  tipoBtn: {
    flex: 1,
    height: 42,
    borderRadius: apple.radius.s,
    borderWidth: 1,
    borderColor: apple.colors.separator,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: apple.colors.bgGrouped,
  },
  tipoText: { fontWeight: '700', fontSize: 13, color: apple.colors.secondaryLabel },
  hint: { fontSize: 11, color: apple.colors.tertiaryLabel, marginTop: 6, marginBottom: 4 },
  input: {
    backgroundColor: apple.colors.bgGrouped,
    borderRadius: apple.radius.s,
    borderWidth: 1,
    borderColor: apple.colors.separator,
    paddingHorizontal: 14,
    height: 44,
    fontSize: 15,
    color: apple.colors.label,
    marginBottom: 6,
  },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 18 },
  cancelBtn: {
    flex: 1,
    height: 46,
    borderRadius: apple.radius.m,
    backgroundColor: apple.colors.bgGrouped,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: { fontWeight: '600', color: apple.colors.label, fontSize: 14 },
  saveBtn: {
    flex: 1,
    height: 46,
    borderRadius: apple.radius.m,
    backgroundColor: apple.colors.blue,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveText: { fontWeight: '700', color: '#fff', fontSize: 14 },
  conceptTag: {
    backgroundColor: '#FEF3C7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 0.5,
    borderColor: '#FDE68A',
  },
  conceptTagText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#92400E',
  },
  gastoExtrasSection: {
    marginTop: 4,
    marginBottom: 4,
  },
  conceptSelectBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: apple.colors.bgGrouped,
    borderRadius: apple.radius.s,
    borderWidth: 1,
    borderColor: apple.colors.separator,
    paddingHorizontal: 12,
    height: 44,
  },
  conceptSelectText: {
    flex: 1,
    fontSize: 13,
    color: apple.colors.secondaryLabel,
    marginLeft: 8,
  },
  evidenceThumbnailCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#F0F9FF',
    borderRadius: apple.radius.s,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    paddingHorizontal: 12,
    height: 44,
  },
  evidenceAttachedText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#0369A1',
  },
  evidenceRemoveBtn: {
    padding: 6,
  },
  evidencePickerRow: {
    flexDirection: 'row',
    gap: 8,
  },
  evidencePickerBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 42,
    backgroundColor: apple.colors.bgGrouped,
    borderRadius: apple.radius.s,
    borderWidth: 1,
    borderColor: apple.colors.separator,
  },
  evidencePickerText: {
    fontSize: 13,
    fontWeight: '600',
    color: apple.colors.label,
  },
});
