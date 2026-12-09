import AppBackground from '../../components/AppBackground';
// src/screens/admin/AdminMorosos.js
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
  Alert,
  Platform,
  Animated,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/FontAwesome';
import { zendapp } from '../../theme/zendappTheme';
import { SkeletonList, SkeletonCarteraCard } from '../../components/Skeleton';
import { appAlert } from '../../components/AppAlert';
import LogoutConfirmModal from '../../components/LogoutConfirmModal';
import { useAuth } from '../../context/AuthContext';
import { getAdminMorosos, castigarCartera, getAdminCastigados, quitarCastigoCartera } from '../../services/adminService';
import { formatCurrency } from '../../utils/currency';
import UserHeaderBadge from '../../components/UserHeaderBadge';
import BillingAlertBanner from '../../components/BillingAlertBanner';
import { useTranslation } from '../../i18n';
import { useHorizontalSwipe } from '../../hooks/useHorizontalSwipe';

const formatMoney = (val, currencyCode = 'COP') => {
  return formatCurrency(val, currencyCode);
};

const formatDate = (isoStr) => {
  if (!isoStr) return 'Sin pagos';
  const parts = isoStr.split('-');
  if (parts.length === 3) return `${parts[2]}/${parts[1]}/${parts[0]}`;
  return isoStr;
};

export default function AdminMorosos() {
  const navigation = useNavigation();
  const { signOut, isReadOnly, refreshBillingStatus } = useAuth();
  const { t } = useTranslation();
  const [items, setItems] = useState([]);
  const [castigados, setCastigados] = useState([]);
  const [activeTab, setActiveTab] = useState('morosos'); // 'morosos' | 'castigados'
  const { panHandlers: swipeHandlers, animatedStyle: swipeAnimStyle } = useHorizontalSwipe({
    keys: ['morosos', 'castigados'],
    currentKey: activeTab,
    onChange: setActiveTab,
  });
  const [filtered, setFiltered] = useState([]);
  const [filteredCastigados, setFilteredCastigados] = useState([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showLogout, setShowLogout] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const morososData = await getAdminMorosos(50);
      setItems(morososData || []);
      try {
        const castigadosData = await getAdminCastigados();
        setCastigados(castigadosData || []);
      } catch (castErr) {
        console.log('Error cargando castigados:', castErr);
        setCastigados([]);
      }
    } catch (err) {
      appAlert('Error', err.message || 'No se pudieron cargar los morosos');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!search.trim()) {
      setFiltered(items);
      setFilteredCastigados(castigados);
    } else {
      const q = search.toLowerCase();
      setFiltered(
        items.filter(
          (i) =>
            i.nombre_cliente?.toLowerCase().includes(q) ||
            i.apellido_cliente?.toLowerCase().includes(q) ||
            i.nombre_vendedor?.toLowerCase().includes(q)
        )
      );
      setFilteredCastigados(
        castigados.filter(
          (i) =>
            i.nombre_cliente?.toLowerCase().includes(q) ||
            i.apellido_cliente?.toLowerCase().includes(q) ||
            i.alias_cliente?.toLowerCase().includes(q) ||
            i.documento_cliente?.toLowerCase().includes(q) ||
            i.nombre_vendedor?.toLowerCase().includes(q)
        )
      );
    }
  }, [search, items, castigados]);

  const onRefresh = () => {
    setRefreshing(true);
    loadData();
    refreshBillingStatus?.();
  };

  const handleCastigar = (item) => {
    if (isReadOnly) {
      return appAlert('Modo Solo Lectura', 'No es posible castigar cartera en modo solo lectura por pago pendiente de suscripción.');
    }
    Alert.alert(
      'Castigar Cartera',
      `¿Deseas castigar el crédito de ${item.nombre_cliente}? Se suspenderán visitas y se bloquearán futuros créditos.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Castigar',
          style: 'destructive',
          onPress: async () => {
            try {
              await castigarCartera(item.invoice_id);
              appAlert('Éxito', 'Crédito castigado');
              loadData();
            } catch (err) {
              appAlert('Error', err.message);
            }
          },
        },
      ]
    );
  };

  const handleQuitarCastigo = (item) => {
    if (isReadOnly) {
      return appAlert('Modo Solo Lectura', 'No es posible quitar el castigo en modo solo lectura por pago pendiente de suscripción.');
    }
    Alert.alert(
      'Quitar Castigo',
      `¿Deseas rehabilitar el crédito de ${item.nombre_cliente} ${item.apellido_cliente || ''}?\n\nVolverá a aparecer en la ruta del vendedor y podrá solicitar nuevos créditos.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Habilitar',
          onPress: async () => {
            try {
              await quitarCastigoCartera(item.invoice_id);
              appAlert('Éxito', 'Cliente habilitado nuevamente');
              loadData();
            } catch (err) {
              appAlert('Error', err.message);
            }
          },
        },
      ]
    );
  };

  const handleOpenCredit = (item) => {
    navigation.navigate('CreditDetail', { invoiceId: item.invoice_id });
  };

  const totalVencido = items.reduce((acc, curr) => acc + (parseFloat(curr.saldo_vencido) || 0), 0);
  const totalCastigado = castigados.reduce((acc, curr) => acc + (parseFloat(curr.saldo) || 0), 0);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <AppBackground />
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>Cartera Morosa</Text>
          <UserHeaderBadge style={{ marginTop: 2, marginBottom: 1 }} />
          <Text style={styles.headerSubtitle}>
            {activeTab === 'morosos'
              ? 'Top 50 clientes con mayor mora'
              : 'Clientes bloqueados en la organización'}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={styles.badgeTop}>
            <Text style={styles.badgeTopText}>
              {activeTab === 'morosos' ? `${items.length} en mora` : `${castigados.length} castigados`}
            </Text>
          </View>
        </View>
      </View>

      <BillingAlertBanner />

      {/* Selector de sección: En Mora / Castigados */}
      <View style={styles.tabsRow}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'morosos' && styles.tabBtnActive]}
          onPress={() => setActiveTab('morosos')}
        >
          <Text style={[styles.tabBtnText, activeTab === 'morosos' && styles.tabBtnTextActive]}>
            En Mora ({items.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'castigados' && styles.tabBtnActive]}
          onPress={() => setActiveTab('castigados')}
        >
          <Text style={[styles.tabBtnText, activeTab === 'castigados' && styles.tabBtnTextActive]}>
            Castigados ({castigados.length})
          </Text>
        </TouchableOpacity>
      </View>

      {/* Banner Total Vencido / Total Castigado */}
      <View style={[styles.banner, activeTab === 'castigados' && { backgroundColor: '#1F2937' }]}>
        <View style={styles.bannerIcon}>
          <Icon name={activeTab === 'morosos' ? 'exclamation-triangle' : 'ban'} size={18} color="#FFFFFF" />
        </View>
        <View style={{ flex: 1, marginLeft: 12 }}>
          <Text style={styles.bannerLabel}>
            {activeTab === 'morosos' ? 'Total Vencido en Mora' : 'Total Saldo Castigado'}
          </Text>
          <Text style={styles.bannerVal}>
            {formatMoney(activeTab === 'morosos' ? totalVencido : totalCastigado)}
          </Text>
        </View>
      </View>

      {/* Buscador */}
      <View style={styles.searchContainer}>
        <Icon name="search" size={14} color={zendapp.colors.textMuted} style={styles.searchIcon} />
        <TextInput
          style={styles.searchInput}
          placeholder={t('morosos.search_placeholder')}
          placeholderTextColor={zendapp.colors.textMuted}
          value={search}
          onChangeText={setSearch}
        />
        {search.length > 0 && (
          <TouchableOpacity onPress={() => setSearch('')}>
            <Icon name="times-circle" size={14} color={zendapp.colors.textMuted} />
          </TouchableOpacity>
        )}
      </View>

      {/* Lista de Morosos o Castigados */}
      <Animated.View style={[{ flex: 1 }, swipeAnimStyle]} {...swipeHandlers}>
        {loading ? (
          <View style={{ flex: 1, paddingTop: 10 }}>
            <SkeletonList count={5} Component={SkeletonCarteraCard} />
          </View>
        ) : activeTab === 'morosos' ? (
        <FlatList
          data={filtered}
          keyExtractor={(item) => item.invoice_id}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.clientName} numberOfLines={1}>
                    {item.nombre_cliente} {item.apellido_cliente || ''}
                  </Text>
                  <Text style={styles.vendedorText}>
                    {t('morosos.vendor')} <Text style={{ fontWeight: '600', color: zendapp.colors.carbon }}>{item.nombre_vendedor}</Text>
                  </Text>
                </View>
                <View style={styles.moraWrap}>
                  <Text style={styles.moraVal}>{formatMoney(item.saldo_vencido)}</Text>
                  <Text style={styles.moraLabel}>{t('morosos.overdue_arrears')}</Text>
                </View>
              </View>

              <View style={styles.divider} />

              <View style={styles.grid}>
                <View style={styles.gridItem}>
                  <Text style={styles.gridLabel}>{t('morosos.total_balance')}</Text>
                  <Text style={styles.gridVal}>{formatMoney(item.saldo)}</Text>
                </View>
                <View style={styles.gridItem}>
                  <Text style={styles.gridLabel}>{t('morosos.overdue_quotas')}</Text>
                  <Text style={[styles.gridVal, { color: zendapp.colors.danger }]}>
                    {item.cuotas_vencidas} / {item.cuotas_totales}
                  </Text>
                </View>
                <View style={styles.gridItem}>
                  <Text style={styles.gridLabel}>{t('morosos.last_payment')}</Text>
                  <Text style={styles.gridVal}>{formatDate(item.fecha_ultimo_pago)}</Text>
                </View>
              </View>

              {/* Botones */}
              <View style={styles.cardFooter}>
                <TouchableOpacity
                  style={styles.btnCastigar}
                  onPress={() => handleCastigar(item)}
                >
                  <Icon name="ban" size={12} color={zendapp.colors.primary} />
                  <Text style={styles.btnCastigarText}>{t('morosos.write_off')}</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.btnVer}
                  onPress={() => handleOpenCredit(item)}
                >
                  <Text style={styles.btnVerText}>{t('morosos.view_credit')}</Text>
                  <Icon name="arrow-right" size={12} color={zendapp.colors.primary} style={{ marginLeft: 6 }} />
                </TouchableOpacity>
              </View>
            </View>
          )}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={zendapp.colors.primary} />}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Icon name="check-circle" size={48} color={zendapp.colors.success} />
              <Text style={styles.emptyTitle}>{t('morosos.excellent_no_arrears')}</Text>
              <Text style={styles.emptySubtitle}>{t('morosos.no_overdue_credits')}</Text>
            </View>
          }
        />
      ) : (
        <FlatList
          data={filteredCastigados}
          keyExtractor={(item) => item.invoice_id}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.clientName} numberOfLines={1}>
                    {item.nombre_cliente} {item.apellido_cliente || ''}
                    {item.alias_cliente ? ` (${item.alias_cliente})` : ''}
                  </Text>
                  <Text style={styles.vendedorText}>
                    Doc: <Text style={{ fontWeight: '600', color: zendapp.colors.carbon }}>{item.documento_cliente || '—'}</Text> · {t('morosos.vendor')}{' '}
                    <Text style={{ fontWeight: '600', color: zendapp.colors.carbon }}>{item.nombre_vendedor}</Text>
                  </Text>
                </View>
                <View style={styles.moraWrap}>
                  <Text style={styles.moraVal}>{formatMoney(item.saldo)}</Text>
                  <Text style={styles.moraLabel}>Saldo castigado</Text>
                </View>
              </View>

              <View style={styles.divider} />

              <View style={styles.grid}>
                <View style={styles.gridItem}>
                  <Text style={styles.gridLabel}>Valor inicial</Text>
                  <Text style={styles.gridVal}>{formatMoney(item.saldo_inicial)}</Text>
                </View>
                <View style={styles.gridItem}>
                  <Text style={styles.gridLabel}>Teléfono</Text>
                  <Text style={styles.gridVal}>{item.telefono_cliente || '—'}</Text>
                </View>
                <View style={styles.gridItem}>
                  <Text style={styles.gridLabel}>{t('morosos.last_payment')}</Text>
                  <Text style={styles.gridVal}>{formatDate(item.fecha_ultimo_pago)}</Text>
                </View>
              </View>

              <View style={styles.cardFooter}>
                <TouchableOpacity
                  style={styles.btnHabilitar}
                  onPress={() => handleQuitarCastigo(item)}
                >
                  <Icon name="unlock" size={12} color={zendapp.colors.success} />
                  <Text style={styles.btnHabilitarText}>Quitar castigo</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.btnVer}
                  onPress={() => handleOpenCredit(item)}
                >
                  <Text style={styles.btnVerText}>{t('morosos.view_credit')}</Text>
                  <Icon name="arrow-right" size={12} color={zendapp.colors.primary} style={{ marginLeft: 6 }} />
                </TouchableOpacity>
              </View>
            </View>
          )}
          contentContainerStyle={styles.listContent}
          showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={zendapp.colors.primary} />}
          ListEmptyComponent={
            <View style={styles.emptyContainer}>
              <Icon name="shield" size={44} color={zendapp.colors.textMuted} />
              <Text style={styles.emptyTitle}>Sin clientes castigados</Text>
              <Text style={styles.emptySubtitle}>No hay carteras castigadas en tu organización</Text>
            </View>
          }
        />
      )}
      </Animated.View>
      <LogoutConfirmModal
        visible={showLogout}
        onClose={() => setShowLogout(false)}
        onConfirm={signOut}
      />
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
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.90)',
    borderBottomWidth: 1,
    borderColor: 'rgba(234, 236, 240, 0.8)',
  },
  headerTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: zendapp.colors.carbon,
    letterSpacing: -0.6,
  },
  headerSubtitle: {
    fontSize: 12,
    color: zendapp.colors.textSecondary,
    marginTop: 1,
    fontWeight: '500',
  },
  badgeTop: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
  },
  badgeTopText: {
    fontSize: 12,
    fontWeight: '700',
    color: zendapp.colors.primary,
  },
  headerLogoutBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    justifyContent: 'center',
    alignItems: 'center',
  },
  tabsRow: {
    flexDirection: 'row',
    marginHorizontal: 16,
    marginTop: 10,
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: 'rgba(216, 220, 228, 0.85)',
    gap: 6,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBtnActive: {
    backgroundColor: zendapp.colors.primary,
  },
  tabBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: zendapp.colors.textSecondary,
  },
  tabBtnTextActive: {
    color: '#FFFFFF',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: zendapp.colors.primary,
    borderRadius: 14,
    marginHorizontal: 16,
    marginVertical: 10,
    padding: 16,
    ...Platform.select({
      ios: {
        shadowColor: zendapp.colors.primary,
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.25,
        shadowRadius: 6,
      },
      android: {
        elevation: 0,
      },
    }),
  },
  bannerIcon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.2)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  bannerLabel: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.85)',
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  bannerVal: {
    fontSize: 22,
    fontWeight: '800',
    color: '#FFFFFF',
    marginTop: 2,
  },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    borderRadius: 10,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
    marginHorizontal: 16,
    marginBottom: 10,
    paddingHorizontal: 12,
    height: 42,
  },
  searchIcon: {
    marginRight: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    color: zendapp.colors.carbon,
  },
  listContent: {
    paddingHorizontal: 16,
    paddingBottom: 120,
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
    fontSize: 15,
    fontWeight: '700',
    color: zendapp.colors.carbon,
  },
  vendedorText: {
    fontSize: 12,
    color: zendapp.colors.textSecondary,
    marginTop: 2,
  },
  moraWrap: {
    alignItems: 'flex-end',
  },
  moraVal: {
    fontSize: 16,
    fontWeight: '800',
    color: zendapp.colors.primary,
  },
  moraLabel: {
    fontSize: 10,
    color: zendapp.colors.textSecondary,
    marginTop: 1,
  },
  divider: {
    height: 1,
    backgroundColor: '#EAECF0',
    marginVertical: 10,
  },
  grid: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(248, 249, 250, 0.75)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(234, 236, 240, 0.8)',
    padding: 10,
  },
  gridItem: {
    flex: 1,
    alignItems: 'center',
  },
  gridLabel: {
    fontSize: 10,
    color: zendapp.colors.textSecondary,
    fontWeight: '600',
    marginBottom: 2,
  },
  gridVal: {
    fontSize: 12,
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
    borderTopColor: '#EAECF0',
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
    fontWeight: '700',
    color: zendapp.colors.primary,
    marginLeft: 5,
  },
  btnHabilitar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: 8,
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
  },
  btnHabilitarText: {
    fontSize: 11,
    fontWeight: '700',
    color: zendapp.colors.success,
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
    fontWeight: '700',
    color: zendapp.colors.carbon,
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
    marginTop: 14,
  },
  emptySubtitle: {
    fontSize: 13,
    color: zendapp.colors.textSecondary,
    marginTop: 4,
    textAlign: 'center',
  },
});
