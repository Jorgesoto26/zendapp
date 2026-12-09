import AppBackground from '../../components/AppBackground';
// src/screens/admin/AdminCarteraDetalle.js
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  Modal,
  ScrollView,
  Platform,
  Image,
  Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Clipboard from '@react-native-clipboard/clipboard';
import Toast from 'react-native-toast-message';
import { getSignedUrl } from '../../services/multimediaService';
import { useRoute, useNavigation } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/FontAwesome';
import { zendapp } from '../../theme/zendappTheme';
import { SkeletonList, SkeletonCarteraCard } from '../../components/Skeleton';
import { appAlert } from '../../components/AppAlert';
import {
  getCarteraDetail,
  castigarCartera,
  getSubordinates,
  trasladarCartera,
} from '../../services/adminService';
import { supabase } from '../../lib/supabase';
import { formatCurrency } from '../../utils/currency';
import { useTranslation } from '../../i18n';

const formatMoney = (val, currencyCode = 'COP') => {
  return formatCurrency(val, currencyCode);
};

export default function AdminCarteraDetalle() {
  const { t } = useTranslation();
  const route = useRoute();
  const navigation = useNavigation();
  const { user } = route.params || {};
  const currentUserId = user?.usuario_id || user?.id;

  const [items, setItems] = useState([]);
  const [filtered, setFiltered] = useState([]);
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('activos');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Estados para Modal de Castigo de Cartera (Requisito 5)
  const [castigoModalVisible, setCastigoModalVisible] = useState(false);
  const [selectedCastigoInvoice, setSelectedCastigoInvoice] = useState(null);
  const [castigando, setCastigando] = useState(false);

  // Estados para Modal de Traslado de Cartera (Requisito 6)
  const [trasladoModalVisible, setTrasladoModalVisible] = useState(false);
  const [destinatarios, setDestinatarios] = useState([]);
  const [selectedDestinoId, setSelectedDestinoId] = useState(null);
  const [loadingDestinatarios, setLoadingDestinatarios] = useState(false);
  const [trasladando, setTrasladando] = useState(false);

  // Estados para Saldados: modal info/edición de cliente y modal lista de créditos
  const [saldadoClientModalVisible, setSaldadoClientModalVisible] = useState(false);
  const [selectedSaldadoClient, setSelectedSaldadoClient] = useState(null);
  const [editingSaldadoClient, setEditingSaldadoClient] = useState(false);
  const [savingSaldadoClient, setSavingSaldadoClient] = useState(false);
  const [saldadoDocPhotoUrl, setSaldadoDocPhotoUrl] = useState(null);
  const [editSaldadoForm, setEditSaldadoForm] = useState({ nombre: '', alias: '', telefono: '', direccion: '' });
  const [creditsListModalVisible, setCreditsListModalVisible] = useState(false);
  const [selectedCreditsClient, setSelectedCreditsClient] = useState(null);

  const loadData = useCallback(async () => {
    if (!currentUserId) return;
    setLoading(true);
    try {
      if (filterStatus === 'saldados') {
        const { data: paidData, error: paidErr } = await supabase
          .from('invoice')
          .select('id, amount, saldo, created_at, currency_code, periodicidad, num_cuotas, client_id, clients(id, nombre, apellido, alias, telefono, direccion, documento, latitud, longitud, foto_documento_path)')
          .eq('usuario_id', currentUserId)
          .lte('saldo', 0)
          .order('created_at', { ascending: false })
          .limit(300);
        if (paidErr) throw paidErr;
        const grouped = new Map();
        for (const inv of (paidData || [])) {
          const c = inv.clients || {};
          const groupKey = String(inv.client_id || c.id || c.documento || inv.id);
          if (!grouped.has(groupKey)) {
            grouped.set(groupKey, {
              invoice_id: inv.id,
              client_id: inv.client_id || c.id,
              nombre_cliente: c.nombre || 'Cliente',
              apellido_cliente: c.apellido || '',
              alias: c.alias || '',
              documento: c.documento || '',
              telefono: c.telefono || '',
              direccion: c.direccion || '',
              latitud: c.latitud || null,
              longitud: c.longitud || null,
              foto_documento_path: c.foto_documento_path || null,
              saldo: Number(inv.saldo || 0),
              valor_credito: Number(inv.amount || 0),
              cuotas_vencidas: 0,
              saldo_vencido: 0,
              currency_code: inv.currency_code || null,
              credits: [],
            });
          }
          grouped.get(groupKey).credits.push({
            invoice_id: inv.id,
            amount: Number(inv.amount || 0),
            saldo: Number(inv.saldo || 0),
            created_at: inv.created_at,
            currency_code: inv.currency_code || null,
            periodicidad: inv.periodicidad || 'diario',
            num_cuotas: inv.num_cuotas || 0,
          });
        }
        setItems(Array.from(grouped.values()));
      } else {
        const data = await getCarteraDetail(currentUserId);
        setItems(data);
      }
    } catch (err) {
      appAlert(t('common.error'), err.message || 'No se pudo cargar el detalle');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [currentUserId, filterStatus, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!search.trim()) {
      setFiltered(items);
    } else {
      const q = search.toLowerCase();
      setFiltered(
        items.filter(
          (i) =>
            i.nombre_cliente?.toLowerCase().includes(q) ||
            i.apellido_cliente?.toLowerCase().includes(q) ||
            i.documento?.toLowerCase().includes(q)
        )
      );
    }
  }, [search, items]);

  const onRefresh = () => {
    setRefreshing(true);
    loadData();
  };

  // Requisito 5: Modal personalizado de confirmacion al castigar cartera
  const openCastigarModal = (invoice) => {
    setSelectedCastigoInvoice(invoice);
    setCastigoModalVisible(true);
  };

  const confirmCastigar = async () => {
    if (!selectedCastigoInvoice) return;
    setCastigando(true);
    try {
      await castigarCartera(selectedCastigoInvoice.invoice_id);
      setCastigoModalVisible(false);
      setSelectedCastigoInvoice(null);
      appAlert(t('common.success'), t('cartera.castigar_success'));
      loadData();
    } catch (err) {
      appAlert(t('common.error'), err.message || 'No se pudo castigar la cartera');
    } finally {
      setCastigando(false);
    }
  };

  // Requisito 6: Abrir modal y cargar vendedores activos autorizados
  const handleOpenTraslado = async () => {
    setTrasladoModalVisible(true);
    setLoadingDestinatarios(true);
    setSelectedDestinoId(null);
    try {
      const subs = await getSubordinates();
      // Filtrar vendedores activos dentro de la misma jerarquia distintos al vendedor origen
      const validos = (subs || []).filter(
        (s) => s.id !== currentUserId && s.activo !== false && s.rol !== 'superadmin'
      );
      setDestinatarios(validos);
      if (validos.length > 0) {
        setSelectedDestinoId(validos[0].id);
      }
    } catch (err) {
      appAlert(t('common.error'), err.message || 'No se pudo cargar la lista de vendedores destino');
    } finally {
      setLoadingDestinatarios(false);
    }
  };

  const confirmTraslado = async () => {
    if (!selectedDestinoId) {
      appAlert(t('common.error'), 'Por favor selecciona el vendedor de destino');
      return;
    }
    setTrasladando(true);
    try {
      const res = await trasladarCartera(currentUserId, selectedDestinoId);
      setTrasladoModalVisible(false);
      const totalClientes = res?.clientes_trasladados ?? items.length;
      appAlert(
        t('cartera.transfer_success'),
        t('cartera.transfer_success_msg', { count: totalClientes })
      );
      loadData();
    } catch (err) {
      appAlert(t('common.error'), err.message || 'No se pudo completar el traslado');
    } finally {
      setTrasladando(false);
    }
  };

  const handleOpenCredit = (invoice) => {
    navigation.navigate('CreditDetail', { invoiceId: invoice.invoice_id });
  };

  return (
    <SafeAreaView style={styles.root}>
      <AppBackground />
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
          <Icon name="chevron-left" size={15} color={zendapp.colors.primary} />
          <Text style={styles.backText}>{t('cartera.title')}</Text>
        </TouchableOpacity>
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {user?.nombre} {user?.apellido || ''}
          </Text>
          <Text style={styles.headerSubtitle}>
            {items.length} {t('cartera.active_clients')}
          </Text>
        </View>

        {/* Boton Trasladar Cartera (Requisito 6) */}
        <TouchableOpacity
          style={styles.btnTrasladarHeader}
          onPress={handleOpenTraslado}
          activeOpacity={0.8}
        >
          <Icon name="exchange" size={12} color="#FFFFFF" style={{ marginRight: 6 }} />
          <Text style={styles.btnTrasladarHeaderText}>{t('cartera.transfer_portfolio')}</Text>
        </TouchableOpacity>
      </View>

      {/* Buscador */}
      <View style={styles.searchContainer}>
        <Icon name="search" size={14} color={zendapp.colors.textMuted} style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          placeholder={t('cartera.search_client_doc')}
          placeholderTextColor={zendapp.colors.textMuted}
          value={search}
          onChangeText={setSearch}
          clearButtonMode="while-editing"
        />
        {search.length > 0 && (
          <TouchableOpacity onPress={() => setSearch('')}>
            <Icon name="times-circle" size={14} color={zendapp.colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      {/* Filtro Activos / Saldados */}
      <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, marginBottom: 10 }}>
        {[
          { key: 'activos', label: 'Activos' },
          { key: 'saldados', label: 'Saldados' },
        ].map((opt) => {
          const active = filterStatus === opt.key;
          return (
            <TouchableOpacity
              key={opt.key}
              onPress={() => setFilterStatus(opt.key)}
              style={{
                flex: 1,
                paddingVertical: 8,
                borderRadius: 10,
                alignItems: 'center',
                backgroundColor: active ? zendapp.colors.primary : '#FFFFFF',
                borderWidth: 1,
                borderColor: active ? zendapp.colors.primary : zendapp.colors.border,
              }}
            >
              <Text style={{ fontSize: 13, fontWeight: '700', color: active ? '#FFFFFF' : zendapp.colors.textSecondary }}>
                {opt.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Lista de Créditos */}
        {loading ? (
          <View style={{ flex: 1, paddingTop: 10 }}>
            <SkeletonList count={5} Component={SkeletonCarteraCard} />
          </View>
        ) : (
        <FlatList
          data={filtered}
          keyExtractor={(item) => String(item.client_id || item.invoice_id)}
          renderItem={({ item }) => {
            if (filterStatus === 'saldados') {
              const hasCoords = item.latitud != null && item.longitud != null && !isNaN(Number(item.latitud)) && !isNaN(Number(item.longitud));
              return (
                <View style={styles.card}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <TouchableOpacity
                      style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: zendapp.colors.primary, alignItems: 'center', justifyContent: 'center' }}
                      activeOpacity={0.75}
                      onPress={async () => {
                        setSelectedSaldadoClient(item);
                        setEditSaldadoForm({
                          nombre: `${item.nombre_cliente || ''} ${item.apellido_cliente || ''}`.trim(),
                          alias: item.alias || '',
                          telefono: item.telefono || '',
                          direccion: item.direccion || '',
                        });
                        setEditingSaldadoClient(false);
                        setSaldadoDocPhotoUrl(null);
                        setSaldadoClientModalVisible(true);
                        if (item.foto_documento_path) {
                          try {
                            const signed = await getSignedUrl(item.foto_documento_path);
                            if (signed) setSaldadoDocPhotoUrl(signed);
                          } catch {}
                        }
                      }}
                    >
                      <Icon name="user" size={18} color="#FFFFFF" />
                    </TouchableOpacity>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.clientName} numberOfLines={1}>
                        {item.nombre_cliente} {item.apellido_cliente || ''}
                      </Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4, flexWrap: 'wrap' }}>
                        <TouchableOpacity
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                          onPress={() => {
                            if (!item.documento) return;
                            Clipboard.setString(String(item.documento));
                            Toast.show({ type: 'success', text1: 'Documento copiado' });
                          }}
                        >
                          <Text style={styles.clientDoc}>Doc: {item.documento || 'S/D'}</Text>
                          {!!item.documento && <Icon name="copy" size={11} color={zendapp.colors.textSecondary} />}
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                          onPress={() => {
                            if (!item.telefono) return;
                            Linking.openURL(`tel:${item.telefono}`).catch(() => {});
                          }}
                        >
                          <Icon name="phone" size={11} color={zendapp.colors.primary} />
                          <Text style={[styles.clientDoc, { color: zendapp.colors.primary, fontWeight: '600' }]}>
                            {item.telefono || 'S/T'}
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                    <TouchableOpacity
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: 17,
                        backgroundColor: hasCoords ? '#FEF2F2' : '#F2F4F7',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onPress={() => {
                        if (!hasCoords) {
                          return appAlert('Ubicación', 'Este cliente no tiene coordenadas GPS registradas.');
                        }
                        const url = Platform.OS === 'ios'
                          ? `http://maps.apple.com/?ll=${item.latitud},${item.longitud}`
                          : `geo:${item.latitud},${item.longitud}?q=${item.latitud},${item.longitud}`;
                        Linking.openURL(url).catch(() => {});
                      }}
                    >
                      <Icon name="map-marker" size={15} color={hasCoords ? '#EE272D' : '#98A2B3'} />
                    </TouchableOpacity>
                  </View>

                  <View style={[styles.cardFooter, { marginTop: 12 }]}>
                    <Text style={{ fontSize: 12, color: zendapp.colors.textSecondary, fontWeight: '600' }}>
                      {(item.credits || []).length} {(item.credits || []).length === 1 ? 'crédito saldado' : 'créditos saldados'}
                    </Text>
                    <TouchableOpacity
                      style={styles.btnVer}
                      onPress={() => {
                        setSelectedCreditsClient(item);
                        setCreditsListModalVisible(true);
                      }}
                    >
                      <Text style={styles.btnVerText}>{t('cartera.view_detail')}</Text>
                      <Icon name="arrow-right" size={12} color={zendapp.colors.primary} style={{ marginLeft: 6 }} />
                    </TouchableOpacity>
                  </View>
                </View>
              );
            }

            const hasVencido = parseFloat(item.saldo_vencido) > 0;
            return (
              <TouchableOpacity
                style={styles.card}
                activeOpacity={0.8}
                onPress={() => handleOpenCredit(item)}
              >
                <View style={styles.cardHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.clientName} numberOfLines={1}>
                      {item.nombre_cliente} {item.apellido_cliente || ''}
                    </Text>
                    <Text style={styles.clientDoc}>
                      Doc: {item.documento || 'S/D'} · Tel: {item.telefono || 'S/T'}
                    </Text>
                  </View>
                  <View style={styles.saldoWrap}>
                    <Text style={styles.saldoVal}>{formatMoney(item.saldo)}</Text>
                    <Text style={styles.saldoLabel}>{t('cartera.current_balance')}</Text>
                  </View>
                </View>

                <View style={styles.divider} />

                <View style={styles.detailGrid}>
                  <View style={styles.gridCol}>
                    <Text style={styles.gridLabel}>{t('cartera.initial_amount')}</Text>
                    <Text style={styles.gridVal}>{formatMoney(item.saldo_inicial)}</Text>
                  </View>
                  <View style={styles.gridCol}>
                    <Text style={styles.gridLabel}>{t('cartera.overdue_balance')}</Text>
                    <Text style={[styles.gridVal, hasVencido && { color: zendapp.colors.danger }]}>
                      {formatMoney(item.saldo_vencido)}
                    </Text>
                  </View>
                  <View style={styles.gridCol}>
                    <Text style={styles.gridLabel}>{t('cartera.quotas')}</Text>
                    <Text style={styles.gridVal}>
                      {item.cuota_actual}/{item.cuotas_totales} ({item.cuotas_restantes} {t('cartera.remaining')})
                    </Text>
                  </View>
                </View>

                {/* Acciones */}
                <View style={styles.cardFooter}>
                  {hasVencido ? (
                    <TouchableOpacity
                      style={styles.btnCastigar}
                      onPress={() => openCastigarModal(item)}
                    >
                      <Icon name="ban" size={12} color={zendapp.colors.primary} />
                      <Text style={styles.btnCastigarText}>{t('cartera.castigar_cartera')}</Text>
                    </TouchableOpacity>
                  ) : <View />}

                  <TouchableOpacity
                    style={styles.btnVer}
                    onPress={() => handleOpenCredit(item)}
                  >
                    <Text style={styles.btnVerText}>{t('cartera.view_detail')}</Text>
                    <Icon name="arrow-right" size={12} color={zendapp.colors.primary} style={{ marginLeft: 6 }} />
                  </TouchableOpacity>
                </View>
              </TouchableOpacity>
            );
          }}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={zendapp.colors.primary} />}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Icon name="inbox" size={44} color={zendapp.colors.border} />
              <Text style={styles.emptyTitle}>{t('cartera.no_credits')}</Text>
              <Text style={styles.emptySubtitle}>{t('cartera.no_credits_sub')}</Text>
            </View>
          }
        />
      )}

      {/* MODAL CASTIGAR CARTERA (Requisito 5) */}
      <Modal
        visible={castigoModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => !castigando && setCastigoModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <View style={styles.modalIconWrapDanger}>
              <Icon name="ban" size={22} color={zendapp.colors.primary} />
            </View>
            <Text style={styles.modalTitle}>{t('cartera.castigar_cartera')}</Text>
            <Text style={styles.modalDesc}>
              {t('cartera.castigar_confirm_msg', {
                name: `${selectedCastigoInvoice?.nombre_cliente || ''} ${selectedCastigoInvoice?.apellido_cliente || ''}`.trim(),
              })}
            </Text>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setCastigoModalVisible(false)}
                disabled={castigando}
              >
                <Text style={styles.modalBtnCancelText}>{t('common.cancel')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnDanger]}
                onPress={confirmCastigar}
                disabled={castigando}
              >
                {castigando ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.modalBtnDangerText}>{t('cartera.castigar_cartera')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* MODAL TRASLADAR CARTERA (Requisito 6) */}
      <Modal
        visible={trasladoModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => !trasladando && setTrasladoModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.trasladoCard}>
            <View style={styles.modalIconWrapPrimary}>
              <Icon name="exchange" size={22} color={zendapp.colors.primary} />
            </View>
            <Text style={styles.modalTitle}>{t('cartera.transfer_portfolio')}</Text>
            <Text style={styles.modalDesc}>
              {t('cartera.transfer_desc')}
            </Text>

            {/* Vendedor Origen */}
            <Text style={styles.fieldLabel}>{t('cartera.origin_vendor')}</Text>
            <View style={styles.readOnlyField}>
              <Icon name="user" size={14} color={zendapp.colors.textSecondary} style={{ marginRight: 8 }} />
              <Text style={styles.readOnlyText}>
                {user?.nombre} {user?.apellido || ''} {t('cartera.selected')}
              </Text>
            </View>

            {/* Vendedor Destino */}
            <Text style={styles.fieldLabel}>{t('cartera.destination_vendor')}</Text>
            {loadingDestinatarios ? (
              <ActivityIndicator size="small" color={zendapp.colors.primary} style={{ marginVertical: 12 }} />
            ) : destinatarios.length === 0 ? (
              <View style={styles.emptyDestinoBox}>
                <Text style={styles.emptyDestinoText}>
                  {t('cartera.no_other_vendors')}
                </Text>
              </View>
            ) : (
              <ScrollView style={styles.destinosList} showsVerticalScrollIndicator={false}>
                {destinatarios.map((v) => {
                  const isSelected = selectedDestinoId === v.id;
                  return (
                    <TouchableOpacity
                      key={v.id}
                      style={[styles.destinoItem, isSelected && styles.destinoItemSelected]}
                      onPress={() => setSelectedDestinoId(v.id)}
                      activeOpacity={0.7}
                    >
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.destinoName, isSelected && styles.destinoNameSelected]}>
                          {v.nombre} {v.apellido || ''}
                        </Text>
                        <Text style={styles.destinoRole}>{v.rol?.toUpperCase()} · ACTIVO</Text>
                      </View>
                      <View style={[styles.radioCircle, isSelected && styles.radioCircleSelected]}>
                        {isSelected && <View style={styles.radioDot} />}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            )}

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setTrasladoModalVisible(false)}
                disabled={trasladando}
              >
                <Text style={styles.modalBtnCancelText}>{t('common.cancel')}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.modalBtn,
                  styles.modalBtnPrimary,
                  (!selectedDestinoId || destinatarios.length === 0) && { opacity: 0.5 },
                ]}
                onPress={confirmTraslado}
                disabled={trasladando || !selectedDestinoId || destinatarios.length === 0}
              >
                {trasladando ? (
                  <ActivityIndicator size="small" color="#fff" />
                ) : (
                  <Text style={styles.modalBtnPrimaryText}>{t('cartera.confirm_transfer')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Información / Edición de Cliente (Saldados) */}
      <Modal
        visible={saldadoClientModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setSaldadoClientModalVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 }}>
          <View style={{ backgroundColor: '#fff', borderRadius: 16, padding: 18, maxHeight: '85%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <Text style={{ fontSize: 17, fontWeight: '800', color: '#1E1E1F' }}>
                {editingSaldadoClient ? 'Editar Cliente' : 'Información del Cliente'}
              </Text>
              <TouchableOpacity onPress={() => setSaldadoClientModalVisible(false)}>
                <Icon name="times" size={18} color="#667085" />
              </TouchableOpacity>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              <Text style={{ fontSize: 11, fontWeight: '700', color: '#667085', marginBottom: 4 }}>NOMBRE</Text>
              {editingSaldadoClient ? (
                <TextInput
                  value={editSaldadoForm.nombre}
                  onChangeText={(v) => setEditSaldadoForm((p) => ({ ...p, nombre: v }))}
                  style={{ borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 10, color: '#1E1E1F' }}
                />
              ) : (
                <Text style={{ fontSize: 14, fontWeight: '600', color: '#1E1E1F', marginBottom: 10 }}>{editSaldadoForm.nombre || '—'}</Text>
              )}

              <Text style={{ fontSize: 11, fontWeight: '700', color: '#667085', marginBottom: 4 }}>ALIAS</Text>
              {editingSaldadoClient ? (
                <TextInput
                  value={editSaldadoForm.alias}
                  onChangeText={(v) => setEditSaldadoForm((p) => ({ ...p, alias: v }))}
                  style={{ borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 10, color: '#1E1E1F' }}
                />
              ) : (
                <Text style={{ fontSize: 14, fontWeight: '600', color: '#1E1E1F', marginBottom: 10 }}>{editSaldadoForm.alias || '—'}</Text>
              )}

              <Text style={{ fontSize: 11, fontWeight: '700', color: '#667085', marginBottom: 4 }}>TELÉFONO</Text>
              {editingSaldadoClient ? (
                <TextInput
                  value={editSaldadoForm.telefono}
                  onChangeText={(v) => setEditSaldadoForm((p) => ({ ...p, telefono: v.replace(/\D/g, '').slice(0, 12) }))}
                  keyboardType="numeric"
                  style={{ borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 10, color: '#1E1E1F' }}
                />
              ) : (
                <Text style={{ fontSize: 14, fontWeight: '600', color: '#1E1E1F', marginBottom: 10 }}>{editSaldadoForm.telefono || '—'}</Text>
              )}

              <Text style={{ fontSize: 11, fontWeight: '700', color: '#667085', marginBottom: 4 }}>DIRECCIÓN</Text>
              {editingSaldadoClient ? (
                <TextInput
                  value={editSaldadoForm.direccion}
                  onChangeText={(v) => setEditSaldadoForm((p) => ({ ...p, direccion: v }))}
                  style={{ borderWidth: 1, borderColor: '#D0D5DD', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 10, color: '#1E1E1F' }}
                />
              ) : (
                <Text style={{ fontSize: 14, fontWeight: '600', color: '#1E1E1F', marginBottom: 10 }}>{editSaldadoForm.direccion || '—'}</Text>
              )}

              <Text style={{ fontSize: 11, fontWeight: '700', color: '#667085', marginBottom: 4 }}>DOCUMENTO (NO EDITABLE)</Text>
              <Text style={{ fontSize: 14, fontWeight: '600', color: '#475467', marginBottom: 12 }}>{selectedSaldadoClient?.documento || '—'}</Text>

              {saldadoDocPhotoUrl ? (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 11, fontWeight: '700', color: '#667085', marginBottom: 6 }}>FOTO DEL DOCUMENTO</Text>
                  <Image source={{ uri: saldadoDocPhotoUrl }} style={{ width: '100%', height: 180, borderRadius: 10, backgroundColor: '#F2F4F7' }} resizeMode="cover" />
                </View>
              ) : null}
            </ScrollView>

            <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
              {editingSaldadoClient ? (
                <>
                  <TouchableOpacity
                    style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#F2F4F7', alignItems: 'center' }}
                    onPress={() => setEditingSaldadoClient(false)}
                    disabled={savingSaldadoClient}
                  >
                    <Text style={{ fontWeight: '700', color: '#344054' }}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#EE272D', alignItems: 'center' }}
                    disabled={savingSaldadoClient}
                    onPress={async () => {
                      if (!editSaldadoForm.nombre.trim()) return appAlert('Error', 'El nombre es obligatorio');
                      setSavingSaldadoClient(true);
                      try {
                        const cid = selectedSaldadoClient?.client_id;
                        if (!cid) throw new Error('No se encontró el ID del cliente');
                        const { error: updErr } = await supabase
                          .from('clients')
                          .update({
                            nombre: editSaldadoForm.nombre.trim(),
                            apellido: '',
                            alias: editSaldadoForm.alias.trim() || null,
                            telefono: editSaldadoForm.telefono.trim() || null,
                            direccion: editSaldadoForm.direccion.trim() || null,
                          })
                          .eq('id', cid);
                        if (updErr) throw updErr;
                        setItems((prev) => prev.map((it) => it.client_id === cid ? {
                          ...it,
                          nombre_cliente: editSaldadoForm.nombre.trim(),
                          apellido_cliente: '',
                          alias: editSaldadoForm.alias.trim(),
                          telefono: editSaldadoForm.telefono.trim(),
                          direccion: editSaldadoForm.direccion.trim(),
                        } : it));
                        setEditingSaldadoClient(false);
                        appAlert('Actualizado', 'Información del cliente actualizada.');
                      } catch (e) {
                        appAlert('Error', e.message || 'No se pudo actualizar el cliente');
                      } finally {
                        setSavingSaldadoClient(false);
                      }
                    }}
                  >
                    {savingSaldadoClient ? <ActivityIndicator color="#fff" size="small" /> : <Text style={{ fontWeight: '700', color: '#fff' }}>Guardar</Text>}
                  </TouchableOpacity>
                </>
              ) : (
                <TouchableOpacity
                  style={{ flex: 1, paddingVertical: 11, borderRadius: 10, backgroundColor: '#1E1E1F', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6 }}
                  onPress={() => setEditingSaldadoClient(true)}
                >
                  <Icon name="pencil" size={13} color="#fff" />
                  <Text style={{ fontWeight: '700', color: '#fff' }}>Editar información</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        </View>
      </Modal>

      {/* Modal Lista de Créditos del Cliente (Saldados) */}
      <Modal
        visible={creditsListModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setCreditsListModalVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <View style={{ backgroundColor: '#fff', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, maxHeight: '75%' }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: '#1E1E1F' }}>
                  Créditos de {selectedCreditsClient?.nombre_cliente} {selectedCreditsClient?.apellido_cliente || ''}
                </Text>
                <Text style={{ fontSize: 12, color: '#667085', marginTop: 2 }}>
                  Toca un crédito para ver su detalle completo
                </Text>
              </View>
              <TouchableOpacity onPress={() => setCreditsListModalVisible(false)}>
                <Icon name="times" size={18} color="#667085" />
              </TouchableOpacity>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              {(selectedCreditsClient?.credits || []).map((c, idx) => (
                <TouchableOpacity
                  key={String(c.invoice_id)}
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: '#EAECF0',
                    backgroundColor: '#F9FAFB',
                    marginBottom: 10,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                  }}
                  onPress={() => {
                    setCreditsListModalVisible(false);
                    navigation.navigate('CreditDetail', {
                      invoiceId: c.invoice_id,
                      hideClientHeader: true,
                    });
                  }}
                >
                  <View>
                    <Text style={{ fontSize: 14, fontWeight: '800', color: '#1E1E1F' }}>
                      Crédito #{(selectedCreditsClient?.credits || []).length - idx} · {formatMoney(c.amount)}
                    </Text>
                    <Text style={{ fontSize: 12, color: '#667085', marginTop: 2 }}>
                      {c.created_at ? new Date(c.created_at).toLocaleDateString() : '—'} · {c.num_cuotas} cuotas ({c.periodicidad})
                    </Text>
                  </View>
                  <Icon name="chevron-right" size={13} color="#667085" />
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'transparent',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.90)',
    borderBottomWidth: 1,
    borderColor: 'rgba(234, 236, 240, 0.8)',
  },
  backBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingRight: 8,
  },
  backText: {
    fontSize: 15,
    fontWeight: '700',
    color: zendapp.colors.primary,
    marginLeft: 4,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: zendapp.colors.carbon,
  },
  headerSubtitle: {
    fontSize: 12,
    color: zendapp.colors.textSecondary,
    marginTop: 1,
  },
  btnTrasladarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: zendapp.colors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  btnTrasladarHeaderText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    marginHorizontal: 16,
    marginVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    height: 42,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
    color: zendapp.colors.carbon,
  },
  listContent: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 32,
  },
  card: {
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 5,
      },
      android: {
        elevation: 0,
      },
    }),
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  clientName: {
    fontSize: 16,
    fontWeight: '700',
    color: zendapp.colors.carbon,
  },
  clientDoc: {
    fontSize: 12,
    color: zendapp.colors.textSecondary,
    marginTop: 2,
  },
  saldoWrap: {
    alignItems: 'flex-end',
  },
  saldoVal: {
    fontSize: 16,
    fontWeight: '800',
    color: zendapp.colors.carbon,
  },
  saldoLabel: {
    fontSize: 11,
    color: zendapp.colors.textSecondary,
    marginTop: 1,
  },
  divider: {
    height: 1,
    backgroundColor: '#EAECF0',
    marginVertical: 12,
  },
  detailGrid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  gridCol: {
    flex: 1,
  },
  gridLabel: {
    fontSize: 11,
    color: zendapp.colors.textSecondary,
    marginBottom: 2,
  },
  gridVal: {
    fontSize: 13,
    fontWeight: '700',
    color: zendapp.colors.carbon,
  },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderColor: '#EAECF0',
  },
  btnCastigar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  btnCastigarText: {
    fontSize: 11,
    color: zendapp.colors.primary,
    fontWeight: '700',
    marginLeft: 5,
  },
  btnVer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  btnVerText: {
    fontSize: 12,
    color: zendapp.colors.carbon,
    fontWeight: '700',
  },
  centerContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: zendapp.colors.carbon,
    marginTop: 12,
  },
  emptySubtitle: {
    fontSize: 13,
    color: zendapp.colors.textSecondary,
    textAlign: 'center',
    marginTop: 4,
    paddingHorizontal: 24,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  trasladoCard: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    maxHeight: '85%',
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  modalIconWrapDanger: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FEF2F2',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  modalIconWrapPrimary: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#FEECEC',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
    alignSelf: 'center',
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: zendapp.colors.carbon,
    textAlign: 'center',
    marginBottom: 6,
  },
  modalDesc: {
    fontSize: 13,
    color: zendapp.colors.textSecondary,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: 16,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: zendapp.colors.textSecondary,
    marginBottom: 6,
    textTransform: 'uppercase',
  },
  readOnlyField: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8F9FA',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#EAECF0',
    marginBottom: 14,
  },
  readOnlyText: {
    fontSize: 13,
    color: zendapp.colors.carbon,
    fontWeight: '600',
  },
  destinosList: {
    maxHeight: 180,
    marginBottom: 14,
  },
  destinoItem: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    backgroundColor: '#F8F9FA',
    borderRadius: 10,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  destinoItemSelected: {
    borderColor: zendapp.colors.primary,
    backgroundColor: '#FEECEC',
  },
  destinoName: {
    fontSize: 13,
    fontWeight: '700',
    color: zendapp.colors.carbon,
  },
  destinoNameSelected: {
    color: zendapp.colors.primary,
  },
  destinoRole: {
    fontSize: 10,
    color: zendapp.colors.textSecondary,
    marginTop: 2,
  },
  radioCircle: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: '#D0D5DD',
    justifyContent: 'center',
    alignItems: 'center',
  },
  radioCircleSelected: {
    borderColor: zendapp.colors.primary,
  },
  radioDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: zendapp.colors.primary,
  },
  emptyDestinoBox: {
    padding: 16,
    backgroundColor: '#F8F9FA',
    borderRadius: 10,
    marginBottom: 14,
  },
  emptyDestinoText: {
    fontSize: 13,
    color: zendapp.colors.textSecondary,
    textAlign: 'center',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginTop: 10,
  },
  modalBtn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalBtnCancel: {
    backgroundColor: '#F2F4F7',
  },
  modalBtnCancelText: {
    fontSize: 14,
    fontWeight: '600',
    color: zendapp.colors.carbon,
  },
  modalBtnDanger: {
    backgroundColor: zendapp.colors.primary,
  },
  modalBtnDangerText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  modalBtnPrimary: {
    backgroundColor: zendapp.colors.primary,
  },
  modalBtnPrimaryText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#FFFFFF',
  },
});
