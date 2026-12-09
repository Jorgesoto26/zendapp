import * as React from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, Platform, Keyboard } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import Icon from 'react-native-vector-icons/FontAwesome';

import LoginScreen from './LoginScreen';
import PinLockScreen from '../components/PinLockScreen';
import SuspendedAccountScreen from './billing/SuspendedAccountScreen';
import Payments from './payments/Payments';
import CrearCliente from './createClient/CrearCliente';
import CajaScreen from './caja/Caja';
import MovementsScreen from './movements/Movements';
import CreditDetail from './creditDetail/CreditDetail';
import {
  AdminUsuarios,
  AdminCartera,
  AdminCarteraDetalle,
  AdminCajas,
  AdminCajaDetalle,
  AdminMorosos,
  AdminReportes,
} from './admin';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from '../i18n';
import { zendapp } from '../theme/zendappTheme';
import {
  registerFcmToken,
  setupNotificationListeners,
  getPendingSaleAuthorizations,
} from '../services/notificationService';
import { eventBus, EVENTS } from '../utils/eventBus';
import { supabase } from '../lib/supabase';
import SaleAuthApprovalModal from './admin/components/SaleAuthApprovalModal';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

export const menuConfig = {
  vendedor: [
    { key: 'payments', title: 'Pagos', route: 'Payments', icon: 'money', permissions: ['vendedor', 'admin'] },
    { key: 'create_sale', title: 'Nueva Venta', route: 'CreateClient', icon: 'user-plus', permissions: ['vendedor', 'admin'] },
    { key: 'movements', title: 'Movimientos', route: 'Movements', icon: 'exchange', permissions: ['vendedor', 'admin'] },
    { key: 'caja', title: 'Caja', route: 'Caja', icon: 'shopping-cart', permissions: ['vendedor', 'admin'] },
  ],
  admin: [
    { key: 'usuarios', title: 'Usuarios', route: 'AdminUsuarios', icon: 'users', permissions: ['admin'] },
    { key: 'cartera', title: 'Cartera', route: 'AdminCartera', icon: 'briefcase', permissions: ['admin'] },
    { key: 'cajas', title: 'Cajas', route: 'AdminCajas', icon: 'archive', permissions: ['admin'] },
    { key: 'morosos', title: 'Morosos', route: 'AdminMorosos', icon: 'exclamation-triangle', permissions: ['admin'] },
    { key: 'reportes', title: 'Reportes', route: 'AdminReportes', icon: 'bar-chart', permissions: ['admin'] },
  ],
  cliente: [
    { key: 'payments', title: 'Mis Pagos', route: 'Payments', icon: 'money', permissions: ['cliente'] },
    { key: 'caja', title: 'Estado', route: 'Caja', icon: 'shopping-cart', permissions: ['cliente'] },
  ],
};

const routeComponents = {
  CreateClient: CrearCliente,
  Payments: Payments,
  Movements: MovementsScreen,
  Caja: CajaScreen,
  AdminUsuarios: AdminUsuarios,
  AdminCartera: AdminCartera,
  AdminCajas: AdminCajas,
  AdminMorosos: AdminMorosos,
  AdminReportes: AdminReportes,
};

function FloatingTabBar({ state, descriptors, navigation }) {
  const insets = useSafeAreaInsets();
  const [keyboardVisible, setKeyboardVisible] = React.useState(false);

  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    const showSub = Keyboard.addListener('keyboardDidShow', () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener('keyboardDidHide', () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  if (keyboardVisible) return null;

  const floatingBottom = Math.max(insets.bottom, 10) + 6;

  return (
    <View
      pointerEvents="box-none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        paddingHorizontal: 16,
        paddingBottom: floatingBottom,
      }}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          height: 62,
          paddingHorizontal: 6,
          borderRadius: 31,
          backgroundColor: '#FFFFFF',
          borderWidth: 1.5,
          borderColor: '#E2E8F0',
          overflow: 'hidden',
          ...Platform.select({
            ios: {
              shadowColor: '#101828',
              shadowOffset: { width: 0, height: 6 },
              shadowOpacity: 0.12,
              shadowRadius: 14,
            },
            android: {
              elevation: 0,
            },
            default: {
              elevation: 0,
            },
          }),
        }}
      >
        {state.routes.map((route, index) => {
          const { options } = descriptors[route.key];
          const label =
            options.tabBarLabel !== undefined
              ? options.tabBarLabel
              : options.title !== undefined
              ? options.title
              : route.name;
          const isFocused = state.index === index;
          const color = isFocused ? zendapp.colors.primary : '#98A2B3';

          const onPress = () => {
            const event = navigation.emit({
              type: 'tabPress',
              target: route.key,
              canPreventDefault: true,
            });
            if (!isFocused && !event.defaultPrevented) {
              navigation.navigate(route.name, route.params);
            }
          };

          const onLongPress = () => {
            navigation.emit({
              type: 'tabLongPress',
              target: route.key,
            });
          };

          return (
            <TouchableOpacity
              key={route.key}
              accessibilityRole="button"
              accessibilityState={isFocused ? { selected: true } : {}}
              accessibilityLabel={options.tabBarAccessibilityLabel}
              onPress={onPress}
              onLongPress={onLongPress}
              activeOpacity={0.75}
              style={{
                flex: 1,
                alignItems: 'center',
                justifyContent: 'center',
                height: '100%',
                borderRadius: 22,
              }}
            >
              {options.tabBarIcon ? options.tabBarIcon({ focused: isFocused, color, size: 20 }) : null}
              <Text
                numberOfLines={1}
                style={{
                  fontSize: 10.5,
                  fontWeight: '700',
                  letterSpacing: 0.1,
                  marginTop: 1,
                  color,
                }}
              >
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

function MainTabs() {
  const { rol } = useAuth();
  const { t } = useTranslation();
  const perfil = rol || 'vendedor';
  const options = menuConfig[perfil] || menuConfig.vendedor;

  const getTabTitle = (item) => {
    switch (item.key) {
      case 'payments':
        return t('menu.payments');
      case 'create_sale':
        return t('menu.create_sale');
      case 'movements':
        return t('menu.movements');
      case 'caja':
        return t('menu.caja');
      case 'usuarios':
        return t('menu.users');
      case 'cartera':
        return t('menu.cartera');
      case 'cajas':
        return t('menu.caja');
      case 'morosos':
        return t('menu.morosos');
      case 'reportes':
        return t('menu.reports');
      default:
        return item.title;
    }
  };

  return (
    <Tab.Navigator
      tabBar={(props) => <FloatingTabBar {...props} />}
      screenOptions={{
        headerShown: false,
      }}
    >
      {options.map(item => (
        <Tab.Screen
          key={item.route}
          name={item.route}
          component={routeComponents[item.route]}
          options={{
            tabBarIcon: ({ color }) => (
              <View style={{ alignItems: 'center', justifyContent: 'center', width: 34, height: 24 }}>
                <Icon name={item.icon} size={20} color={color} />
              </View>
            ),
            tabBarLabel: getTabTitle(item),
          }}
        />
      ))}
    </Tab.Navigator>
  );
}

function RootNavigator() {
  const { session, loading, isSuspended, isPinLocked, hasPin, rol, userId } = useAuth();
  const [pendingAuthRequest, setPendingAuthRequest] = React.useState(null);

  React.useEffect(() => {
    if (!session || isPinLocked) return;

    registerFcmToken();
    const unsubFcm = setupNotificationListeners();

    const isAdmin = rol === 'admin' || rol === 'superadmin';
    if (!isAdmin) {
      return () => {
        unsubFcm();
      };
    }

    getPendingSaleAuthorizations().then((list) => {
      if (Array.isArray(list) && list.length > 0) {
        setPendingAuthRequest(list[0]);
      }
    });

    const unsubBus = eventBus.on(EVENTS.SALE_AUTH_REQUEST_RECEIVED, (req) => {
      if (req?.id) {
        setPendingAuthRequest(req);
      }
    });

    const channel = supabase
      .channel(`admin_sale_auth_${userId || 'all'}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'sale_authorization_requests',
        },
        (payload) => {
          const row = payload?.new;
          if (row && row.estado === 'pendiente' && (!userId || row.admin_id === userId)) {
            getPendingSaleAuthorizations().then((list) => {
              const matched = list.find((item) => item.id === row.id) || row;
              setPendingAuthRequest(matched);
            });
          }
        }
      )
      .subscribe();

    return () => {
      unsubFcm();
      unsubBus();
      try {
        supabase.removeChannel(channel);
      } catch {}
    };
  }, [session, isPinLocked, rol, userId]);

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#F8F9FB' }}>
        <ActivityIndicator size="large" color={zendapp.colors.primary} />
      </View>
    );
  }

  // La pantalla de acceso visible por defecto es SIEMPRE PinLockScreen (con teclado numérico de 5 dígitos).
  // Solo se accede al interior de la app si está explícitamente desbloqueada con sesión activa.
  if (isPinLocked || !session) {
    return <PinLockScreen />;
  }

  return (
    <>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {session ? (
          isSuspended ? (
            <Stack.Screen name="Suspended" component={SuspendedAccountScreen} />
          ) : (
            <>
              <Stack.Screen name="Main" component={MainTabs} />
              <Stack.Screen name="CreditDetail" component={CreditDetail} options={{ headerShown: false }} />
              <Stack.Screen name="AdminCarteraDetalle" component={AdminCarteraDetalle} options={{ headerShown: false }} />
              <Stack.Screen name="AdminCajaDetalle" component={AdminCajaDetalle} options={{ headerShown: false }} />
            </>
          )
        ) : (
          <Stack.Screen name="Login" component={LoginScreen} />
        )}
      </Stack.Navigator>
      <SaleAuthApprovalModal
        visible={!!pendingAuthRequest}
        request={pendingAuthRequest}
        onClose={() => setPendingAuthRequest(null)}
        onResponded={() => {
          getPendingSaleAuthorizations().then((list) => {
            setPendingAuthRequest(list.length > 0 ? list[0] : null);
          });
        }}
      />
    </>
  );
}

export default function Navigation() {
  return (
    <NavigationContainer>
      <RootNavigator />
    </NavigationContainer>
  );
} 