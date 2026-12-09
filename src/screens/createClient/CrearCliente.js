import AppBackground from '../../components/AppBackground';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  BackHandler,
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Animated,
  Modal,
  FlatList,
  Image,
  Switch,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/FontAwesome';
import { getData, getDbConnection } from '../../database/db';
import { apple } from '../../theme/appleTheme';
import { AppleButton } from '../../components/AppleButton';
import AnimatedSegmentedControl from '../../components/AnimatedSegmentedControl';
import { appAlert } from '../../components/AppAlert';
import { useAuth } from '../../context/AuthContext';
import { getCajaActual } from '../../services/cajaService';
import { getCurrentLocationOrNull } from '../../services/movementsService';
import { SyncWithSupabase } from '../../utils/sync';
import { supabase } from '../../lib/supabase';
import {
  formatMoneyInput,
  parseMoneyToNumeric,
  FormatMoneyDecimales,
  getAndIncrementConsecutivo,
} from '../../utils/utilities';
import {
  formatCurrency,
  getCurrencySymbol,
  getCurrencyDecimals,
  parseMoneyToNumericByCurrency,
} from '../../utils/currency';
import { eventBus, EVENTS } from '../../utils/eventBus';
import SaleAuthModal from './components/SaleAuthModal';
import {
  capturePhotoFromCamera,
  pickPhotoFromGallery,
  uploadEvidence,
} from '../../services/multimediaService';
import EvidencePreviewModal from '../../components/EvidencePreviewModal';
import UserHeaderBadge from '../../components/UserHeaderBadge';
import BillingAlertBanner from '../../components/BillingAlertBanner';
import { useTranslation } from '../../i18n';

/**
 * Agrega meses a una fecha respetando la cantidad de días de cada mes (ej. 31 de enero -> 28/29 feb)
 */
function addMonths(date, months) {
  const d = new Date(date);
  const targetMonth = d.getMonth() + months;
  const targetYear = d.getFullYear() + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const originalDay = d.getDate();
  const daysInTargetMonth = new Date(targetYear, normalizedMonth + 1, 0).getDate();
  const day = Math.min(originalDay, daysInTargetMonth);
  return new Date(targetYear, normalizedMonth, day);
}

const FormField = React.memo(({
  label,
  value,
  onChangeText,
  onBlur,
  placeholder,
  keyboardType,
  icon,
  maxLength,
  hint,
  error,
  editable = true,
}) => (
  <View style={styles.field}>
    <View style={styles.fieldLabelRow}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {hint ? <Text style={styles.fieldCounter}>{hint}</Text> : null}
    </View>
    <View style={[styles.inputWrap, error ? styles.inputWrapError : null, !editable && styles.inputWrapDisabled]}>
      {icon && <Icon name={icon} size={14} color={error ? apple.colors.danger : apple.colors.tertiaryLabel} style={{ marginRight: 8 }} />}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onBlur={onBlur}
        placeholder={placeholder}
        placeholderTextColor={apple.colors.tertiaryLabel}
        style={[styles.input, !editable && { color: apple.colors.secondaryLabel }]}
        keyboardType={keyboardType}
        maxLength={maxLength}
        editable={editable}
      />
    </View>
    {error ? <Text style={styles.errorText}>{error}</Text> : null}
  </View>
));

const CrearCliente = () => {
  const { t } = useTranslation();
  const navigation = useNavigation();
  const route = useRoute();
  const { userId, profile, isReadOnly } = useAuth();
  const userCurrency = profile?.currency_code || 'COP';
  const fade = useRef(new Animated.Value(0)).current;

  const [formData, setFormData] = useState({
    nombre: '',
    apellido: '',
    alias: '',
    direccion: '',
    telefono: '',
    genero: 'masculino',
    documento: '',
    valor: '',
    numCuotas: '30',
    tasaInteres: '20',
  });

  const [periodicidad, setPeriodicidad] = useState('diario'); // 'diario' | 'semanal' | 'mensual'
  const [pagoAdelantado, setPagoAdelantado] = useState(false);
  const [fotoDocumento, setFotoDocumento] = useState(null);
  const [previewDocModal, setPreviewDocModal] = useState(false);

  const [isFormValid, setIsFormValid] = useState(false);
  const [conceptosInteres, setConceptosInteres] = useState([]);
  const [conceptosPlazo, setConceptosPlazo] = useState([]);
  const [saving, setSaving] = useState(false);

  // Renovacion de credito
  const [previousInvoiceId, setPreviousInvoiceId] = useState(null);
  const [renewalClientName, setRenewalClientName] = useState(null);
  const [showRenewModal, setShowRenewModal] = useState(false);
  const [paidClientsList, setPaidClientsList] = useState([]);
  const [searchRenewText, setSearchRenewText] = useState('');
  const [activePortfolioWarning, setActivePortfolioWarning] = useState(null);
  const [castigadoBlocked, setCastigadoBlocked] = useState(null);
  const [saleAuthModal, setSaleAuthModal] = useState({ visible: false, saleParams: null });
  const authBypassRef = useRef(null);

  useEffect(() => {
    Animated.timing(fade, { toValue: 1, duration: 400, useNativeDriver: true }).start();
    LoadData();
  }, []);

  const handleClearRenewal = useCallback(() => {
    setPreviousInvoiceId(null);
    setRenewalClientName(null);
    setFormData({
      nombre: '',
      apellido: '',
      alias: '',
      direccion: '',
      telefono: '',
      genero: 'masculino',
      documento: '',
      valor: '',
      numCuotas: '30',
      tasaInteres: '20',
    });
    setFotoDocumento(null);
    setPagoAdelantado(false);
    setPeriodicidad('diario');
    setActivePortfolioWarning(null);
    setCastigadoBlocked(null);
    setShowRenewModal(false);
    setSearchRenewText('');
  }, []);

  // Recibir renovacion desde rutas externas (ej. CreditDetail)
  useEffect(() => {
    if (route.params?.renewClient) {
      const rc = route.params.renewClient;
      setPreviousInvoiceId(rc.id || null);
      setRenewalClientName(`${rc.nombre || ''} ${rc.apellido || ''}`.trim());
      setFormData(p => ({
        ...p,
        nombre: rc.nombre || '',
        apellido: rc.apellido || '',
        alias: rc.alias || '',
        direccion: rc.direccion || '',
        telefono: (rc.telefono || '').replace(/\D/g, '').slice(0, 12),
        documento: (rc.documento || '').trim().slice(0, 12),
        genero: rc.genero || p.genero || 'masculino',
      }));
      navigation.setParams({ renewClient: undefined });
    }
  }, [route.params?.renewClient, navigation]);

  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        navigation.navigate('Payments');
        return true;
      });
      const beforeRemove = navigation.addListener('beforeRemove', (e) => {
        if (e.data.action.type === 'GO_BACK') {
          e.preventDefault();
          navigation.navigate('Payments');
        }
      });
      return () => {
        sub.remove();
        beforeRemove();
        handleClearRenewal();
      };
    }, [navigation, handleClearRenewal])
  );

  const LoadData = async () => {
    try {
      const db = await getDbConnection();
      const conceptosData = await getData(db, 'SELECT * FROM concepts');
      if (conceptosData) {
        setConceptosInteres(conceptosData.filter(c => c.tipo === 'interes'));
        setConceptosPlazo(conceptosData.filter(c => c.tipo === 'plazo'));
      }
      // Cargar clientes con creditos saldados para renovacion (local + cache ligero de Supabase)
      const paid = await getData(
        db,
        `SELECT id, nombreUno, apellidoUno, alias, celular, documento, direccion, saldo
         FROM facturas
         WHERE saldo <= 0 OR estado = 'cancel'
         GROUP BY documento
         ORDER BY fecha DESC LIMIT 50`
      );
      let cachedPaid = [];
      try {
        cachedPaid = await getData(db, `SELECT id, nombre AS nombreUno, apellido AS apellidoUno, alias, documento, celular, direccion FROM paid_clients_cache`) || [];
      } catch { }
      const mergedMap = new Map();
      for (const p of (paid || [])) mergedMap.set(String(p.id), p);
      for (const c of cachedPaid) {
        if (!mergedMap.has(String(c.id))) mergedMap.set(String(c.id), c);
      }
      setPaidClientsList(Array.from(mergedMap.values()));
    } catch (e) {
      console.error('Error cargando conceptos en CrearCliente:', e);
    }
  };

  // Validaciones en tiempo real
  const cleanTel = useMemo(() => (formData.telefono || '').replace(/\D/g, ''), [formData.telefono]);
  const cleanDoc = useMemo(() => (formData.documento || '').trim(), [formData.documento]);

  useEffect(() => {
    let active = true;
    const checkDocPortfolio = async () => {
      if (!cleanDoc || cleanDoc.length < 6) {
        if (active) {
          setActivePortfolioWarning(null);
          setCastigadoBlocked(null);
        }
        return;
      }
      try {
        const db = await getDbConnection();

        // 1. Verificar bloqueo por cartera castigada en la organización (caché local + respaldo remoto)
        let blockedInfo = null;
        try {
          const castRows = await getData(
            db,
            `SELECT documento, nombre, apellido FROM castigados_cache WHERE TRIM(documento) = ? LIMIT 1`,
            [cleanDoc]
          );
          if (castRows && castRows.length > 0) {
            const cName = `${castRows[0].nombre || ''} ${castRows[0].apellido || ''}`.trim() || 'Este cliente';
            blockedInfo = { documento: cleanDoc, clientName: cName };
          }
        } catch { }

        if (!blockedInfo) {
          try {
            const { data: remoteCast, error: remoteCastErr } = await supabase.rpc('get_castigados_docs_org');
            if (!remoteCastErr && Array.isArray(remoteCast)) {
              const found = remoteCast.find(r => (r?.documento || '').trim() === cleanDoc);
              if (found) {
                const cName = `${found.nombre || ''} ${found.apellido || ''}`.trim() || 'Este cliente';
                blockedInfo = { documento: cleanDoc, clientName: cName };
              }
            }
          } catch { }
        }

        if (!active) return;
        setCastigadoBlocked(blockedInfo);

        const rows = await getData(
          db,
          `SELECT nombreUno, apellidoUno, saldo
           FROM facturas
           WHERE documento = ? AND saldo > 0 AND (estado IS NULL OR estado != 'cancel')`,
          [cleanDoc]
        );
        if (!active) return;
        if (rows && rows.length > 0) {
          const totalSaldo = rows.reduce((sum, r) => sum + (Number(r.saldo) || 0), 0);
          const first = rows[0];
          const clientName = `${first.nombreUno || ''} ${first.apellidoUno || ''}`.trim() || 'Este cliente';
          setActivePortfolioWarning({
            count: rows.length,
            totalSaldo,
            clientName,
          });
        } else {
          setActivePortfolioWarning(null);
        }
      } catch {
        if (active) setActivePortfolioWarning(null);
      }
    };
    const timer = setTimeout(() => {
      checkDocPortfolio();
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cleanDoc]);

  const telError = useMemo(() => {
    if (!formData.telefono) return null;
    if (cleanTel.length < 10) return `Mínimo 10 dígitos (actual: ${cleanTel.length})`;
    if (cleanTel.length > 12) return `Máximo 12 dígitos (actual: ${cleanTel.length})`;
    return null;
  }, [formData.telefono, cleanTel]);

  const docError = useMemo(() => {
    if (!formData.documento) return null;
    if (cleanDoc.length < 6) return `Mínimo 6 caracteres (actual: ${cleanDoc.length})`;
    if (cleanDoc.length > 12) return `Máximo 12 caracteres (actual: ${cleanDoc.length})`;
    return null;
  }, [formData.documento, cleanDoc]);

  const cuotasError = useMemo(() => {
    if (!formData.numCuotas) return 'Ingresa la cantidad de cuotas';
    const n = parseInt(formData.numCuotas, 10);
    if (isNaN(n) || n < 1 || n > 90) return 'La cantidad debe ser entre 1 y 90';
    return null;
  }, [formData.numCuotas]);

  const interesError = useMemo(() => {
    if (!formData.tasaInteres) return 'Ingresa el porcentaje de interés';
    const n = parseFloat(formData.tasaInteres);
    if (isNaN(n) || n < 0 || n > 100) return 'El interés debe ser entre 0% y 100%';
    return null;
  }, [formData.tasaInteres]);

  useEffect(() => {
    const isTelValid = cleanTel.length >= 10 && cleanTel.length <= 12;
    const isDocValid = cleanDoc.length >= 6 && cleanDoc.length <= 12;
    const isValorValid = parseMoneyToNumericByCurrency(formData.valor, userCurrency) > 0;
    const isNombreValid = (formData.nombre || '').trim() !== '';
    const isDireccionValid = (formData.direccion || '').trim() !== '';
    const isCuotasValid = !cuotasError;
    const isInteresValid = !interesError;

    setIsFormValid(
      isTelValid &&
      isDocValid &&
      isValorValid &&
      isNombreValid &&
      isDireccionValid &&
      isCuotasValid &&
      isInteresValid
    );
  }, [formData, cleanTel, cleanDoc, cuotasError, interesError]);

  // Calculo de la Cuota Estimada
  const quoteSummary = useMemo(() => {
    const montoNum = parseMoneyToNumericByCurrency(formData.valor, userCurrency);
    if (!montoNum || montoNum <= 0) return null;

    const cuotasNum = parseInt(formData.numCuotas, 10);
    if (isNaN(cuotasNum) || cuotasNum < 1 || cuotasNum > 90) return null;

    const tasaNum = parseFloat(formData.tasaInteres);
    if (isNaN(tasaNum) || tasaNum < 0) return null;

    const tasaFrac = tasaNum > 1 ? tasaNum / 100.0 : tasaNum;
    const montoInteres = Math.round(montoNum * tasaFrac);
    const totalFactura = montoNum + montoInteres;
    const valorCuota = Math.round(totalFactura / cuotasNum);

    // Calcular fecha del próximo día de recaudo
    const now = new Date();
    let proximoRecaudoDate = new Date();
    if (periodicidad === 'semanal') {
      proximoRecaudoDate.setDate(now.getDate() + 7);
    } else if (periodicidad === 'mensual') {
      proximoRecaudoDate = addMonths(now, 1);
    } else {
      proximoRecaudoDate.setDate(now.getDate() + 1);
    }
    const yProx = proximoRecaudoDate.getFullYear();
    const mProx = String(proximoRecaudoDate.getMonth() + 1).padStart(2, '0');
    const dProx = String(proximoRecaudoDate.getDate()).padStart(2, '0');
    const proximoRecaudoStr = `${yProx}-${mProx}-${dProx}`;

    return {
      capital: montoNum,
      tasaPorcentaje: tasaNum,
      montoInteres,
      totalFactura,
      numCuotas: cuotasNum,
      valorCuota,
      periodicidad,
      proximoRecaudoStr,
      pagoAdelantado,
      saldoInicial: pagoAdelantado ? totalFactura - valorCuota : totalFactura,
    };
  }, [formData.valor, formData.numCuotas, formData.tasaInteres, periodicidad, pagoAdelantado, userCurrency]);

  const handleChange = useCallback((name, value) => {
    if (name === 'valor') {
      const formatted = formatMoneyInput(value, userCurrency);
      setFormData(p => ({ ...p, [name]: formatted }));
      return;
    }
    if (name === 'telefono') {
      const digitsOnly = (value || '').replace(/\D/g, '').slice(0, 12);
      setFormData(p => ({ ...p, [name]: digitsOnly }));
      return;
    }
    if (name === 'documento') {
      setFormData(p => ({ ...p, [name]: (value || '').slice(0, 12) }));
      return;
    }
    if (name === 'numCuotas') {
      const cleanInt = (value || '').replace(/\D/g, '').slice(0, 2);
      setFormData(p => ({ ...p, numCuotas: cleanInt }));
      return;
    }
    if (name === 'tasaInteres') {
      const cleanRate = (value || '').replace(/[^0-9.]/g, '').slice(0, 5);
      setFormData(p => ({ ...p, tasaInteres: cleanRate }));
      return;
    }
    setFormData(p => ({ ...p, [name]: value }));
  }, [userCurrency]);

  const handleSelectQuickCuotas = (cuotas) => {
    setFormData(p => ({ ...p, numCuotas: String(cuotas) }));
  };

  const handleSelectQuickInteres = (tasa) => {
    setFormData(p => ({ ...p, tasaInteres: String(tasa) }));
  };

  const handleGeneroChange = g => setFormData(p => ({ ...p, genero: g }));

  // Capturar o seleccionar foto del documento
  const handleTakeDocPhoto = async () => {
    try {
      const photo = await capturePhotoFromCamera('DOCUMENT');
      if (!photo.cancelled && photo.uri) {
        setFotoDocumento(photo);
      }
    } catch (e) {
      appAlert('Cámara', e.message);
    }
  };

  const handlePickDocGallery = async () => {
    try {
      const photo = await pickPhotoFromGallery('DOCUMENT');
      if (!photo.cancelled && photo.uri) {
        setFotoDocumento(photo);
      }
    } catch (e) {
      appAlert('Galería', e.message);
    }
  };

  // Seleccionar cliente para renovacion
  const handleSelectRenewalClient = async (client) => {
    setPreviousInvoiceId(client.id);
    const initialName = `${client.nombreUno || ''} ${client.apellidoUno || ''}`.trim();
    setRenewalClientName(initialName);
    setShowRenewModal(false);

    if (client.documento || client.celular || client.direccion) {
      setFormData(p => ({
        ...p,
        nombre: client.nombreUno || '',
        apellido: client.apellidoUno || '',
        alias: client.alias || '',
        direccion: client.direccion || '',
        telefono: (client.celular || '').replace(/\D/g, '').slice(0, 12),
        documento: (client.documento || '').trim().slice(0, 12),
      }));
      return;
    }

    // Si solo vino id y nombre del cache ligero, consultar sus datos por id en Supabase
    try {
      const { data: invData } = await supabase
        .from('invoice')
        .select('id, clients(nombre, apellido, alias, telefono, direccion, documento)')
        .eq('id', client.id)
        .maybeSingle();
      const c = invData?.clients;
      if (c) {
        const nombre = c.nombre || '';
        const apellido = c.apellido || '';
        setRenewalClientName(`${nombre} ${apellido}`.trim() || initialName);
        setFormData(p => ({
          ...p,
          nombre,
          apellido,
          alias: c.alias || '',
          direccion: c.direccion || '',
          telefono: (c.telefono || '').replace(/\D/g, '').slice(0, 12),
          documento: (c.documento || '').trim().slice(0, 12),
        }));
      }
    } catch (e) {
      console.log('Error cargando detalle de cliente para renovacion:', e);
    }
  };

  const handleSubmit = async (bypassAuth = false) => {
    const isAuthorizedBypass = bypassAuth === true && authBypassRef.current !== null;
    if (isReadOnly) {
      appAlert(
        'Modo Solo Lectura',
        'No es posible registrar nuevos créditos mientras la suscripción mensual esté vencida. Comunícate con el administrador para regularizar el pago.'
      );
      return;
    }

    if (!userId) {
      appAlert('Error', 'Sesión no válida. Por favor inicia sesión nuevamente.');
      return;
    }

    if (cleanTel.length < 10 || cleanTel.length > 12) {
      appAlert('Teléfono inválido', `El teléfono debe tener entre 10 y 12 dígitos. Actualmente tiene ${cleanTel.length}.`);
      return;
    }
    if (cleanDoc.length < 6 || cleanDoc.length > 12) {
      appAlert('Documento inválido', `El documento debe tener entre 6 y 12 caracteres. Actualmente tiene ${cleanDoc.length}.`);
      return;
    }

    const montoNum = parseMoneyToNumericByCurrency(formData.valor, userCurrency);
    if (!montoNum || montoNum <= 0) {
      appAlert('Valor inválido', 'El monto del crédito debe ser mayor a 0');
      return;
    }

    if (!quoteSummary) {
      appAlert('Faltan datos', 'Por favor verifica la cantidad de cuotas y el interés del crédito.');
      return;
    }

    // Validacion de limite maximo de venta por usuario
    const maxVenta = parseFloat(profile?.dinero_max_venta) || 0;
    if (maxVenta > 0 && montoNum > maxVenta && !isAuthorizedBypass) {
      setSaleAuthModal({
        visible: true,
        saleParams: {
          vendedorId: userId,
          documento: cleanDoc,
          clienteNombre: `${formData.nombre || ''} ${formData.apellido || ''}`.trim(),
          monto: montoNum,
          maxVenta,
          interes: quoteSummary?.tasaInteres ?? formData.tasaInteres,
          numCuotas: quoteSummary?.numCuotas ?? formData.numCuotas,
          currencyCode: userCurrency,
        },
      });
      return;
    }
    if (isAuthorizedBypass) {
      authBypassRef.current = null;
    }

    // Validacion de limite maximo de cuotas por usuario
    const maxCuotas = parseInt(profile?.max_cuotas, 10) || 0;
    if (maxCuotas > 0 && quoteSummary && quoteSummary.numCuotas > maxCuotas) {
      appAlert(
        'Límite de cuotas excedido',
        `La cantidad de cuotas (${quoteSummary.numCuotas}) supera el máximo permitido para tu usuario (${maxCuotas} cuotas).`
      );
      return;
    }

    // Bloqueo estricto por cartera castigada en toda la organización
    try {
      const dbCast = await getDbConnection();
      let blocked = castigadoBlocked;
      if (!blocked) {
        try {
          const castRows = await getData(
            dbCast,
            `SELECT documento, nombre, apellido FROM castigados_cache WHERE TRIM(documento) = ? LIMIT 1`,
            [cleanDoc]
          );
          if (castRows && castRows.length > 0) {
            blocked = {
              documento: cleanDoc,
              clientName: `${castRows[0].nombre || ''} ${castRows[0].apellido || ''}`.trim() || 'Este cliente',
            };
          }
        } catch { }
      }
      if (!blocked) {
        try {
          const { data: remoteCast, error: remoteCastErr } = await supabase.rpc('get_castigados_docs_org');
          if (!remoteCastErr && Array.isArray(remoteCast)) {
            const found = remoteCast.find(r => (r?.documento || '').trim() === cleanDoc);
            if (found) {
              blocked = {
                documento: cleanDoc,
                clientName: `${found.nombre || ''} ${found.apellido || ''}`.trim() || 'Este cliente',
              };
            }
          }
        } catch { }
      }
      if (blocked) {
        setCastigadoBlocked(blocked);
        appAlert(
          'Cliente bloqueado',
          `${blocked.clientName} (Doc. ${cleanDoc}) tiene una cartera castigada en la organización y no puede recibir nuevos créditos.\n\nSolo un administrador puede quitar el castigo.`
        );
        return;
      }
    } catch { }

    // Verificar si el cliente ya tiene cartera activa con saldo > 0
    try {
      const dbCheck = await getDbConnection();
      const activeRows = await getData(
        dbCheck,
        `SELECT nombreUno, apellidoUno, saldo
         FROM facturas
         WHERE documento = ? AND saldo > 0 AND (estado IS NULL OR estado != 'cancel')`,
        [cleanDoc]
      );
      if (activeRows && activeRows.length > 0) {
        const totalSaldoActivo = activeRows.reduce((sum, r) => sum + (Number(r.saldo) || 0), 0);
        const existingName =
          `${activeRows[0].nombreUno || ''} ${activeRows[0].apellidoUno || ''}`.trim() ||
          `${formData.nombre || ''} ${formData.apellido || ''}`.trim() ||
          'Este cliente';

        appAlert(
          'Cliente con cartera activa',
          `${existingName} (Doc. ${cleanDoc}) ya tiene ${activeRows.length} crédito(s) activo(s) con un saldo pendiente total de ${FormatMoneyDecimales(totalSaldoActivo, userCurrency)}.\n\n¿Deseas crearle un nuevo crédito adicional?`,
          [
            {
              text: 'Cancelar',
              style: 'cancel',
              onPress: () => handleClearRenewal(),
            },
            {
              text: 'Sí, crear crédito',
              onPress: () => executeSaleSave(montoNum),
            },
          ]
        );
        return;
      }
    } catch (errCheck) {
      console.log('Error verificando cartera activa:', errCheck);
    }

    await executeSaleSave(montoNum);
  };

  const executeSaleSave = async (montoNum) => {
    setSaving(true);
    try {
      const cajaAbierta = await getCajaActual();
      if (!cajaAbierta) {
        appAlert('Sin caja abierta', 'No tienes una caja abierta. Ve a la sección Caja y abre una antes de registrar ventas.');
        setSaving(false);
        return;
      }

      const database = await getDbConnection();
      const { nombre, apellido, alias, direccion, genero } = formData;
      const { numCuotas, totalFactura, valorCuota, tasaPorcentaje, proximoRecaudoStr } = quoteSummary;

      // 1. Subir fotografía del documento a Storage si se adjuntó
      let uploadedDocPath = null;
      if (fotoDocumento?.uri) {
        try {
          const upDoc = await uploadEvidence({
            uri: fotoDocumento.uri,
            base64: fotoDocumento.base64,
            tipoEvidencia: 'documento_identidad',
            tablaRelacionada: 'clients',
            registroId: cleanDoc,
            originalName: fotoDocumento.fileName || `documento_${cleanDoc}.jpg`,
            mimeType: fotoDocumento.type || 'image/jpeg',
            originalSize: fotoDocumento.fileSize || 0,
            compressedSize: fotoDocumento.fileSize || 0,
          });
          uploadedDocPath = upDoc?.filePath || fotoDocumento.uri;
        } catch (errUpDoc) {
          console.log('Error subiendo foto de documento a Storage:', errUpDoc);
          uploadedDocPath = fotoDocumento.uri;
        }
      }

      // 2. Mapear conceptos para compatibilidad con foreign keys
      let matchingInteresId = 9; // 10% por defecto
      if (conceptosInteres.length > 0) {
        const foundInt = conceptosInteres.find(c =>
          c.valor === `${Math.round(tasaPorcentaje)}%` ||
          c.valor.startsWith(String(Math.round(tasaPorcentaje)))
        );
        if (foundInt) matchingInteresId = foundInt.id;
      }

      let matchingPlazoId = 103; // 30 días por defecto
      if (conceptosPlazo.length > 0) {
        const foundPlazo = conceptosPlazo.find(c => c.valor.startsWith(String(numCuotas)));
        if (foundPlazo) matchingPlazoId = foundPlazo.id;
      }

      // 3. Captura segura de ubicacion
      let latitudStr = null;
      let longitudStr = null;
      try {
        const loc = await getCurrentLocationOrNull();
        if (loc && loc.lat != null && loc.lng != null) {
          latitudStr = String(loc.lat);
          longitudStr = String(loc.lng);
        }
      } catch (locErr) {
        console.log('Advertencia obteniendo geolocalizacion:', locErr);
      }

      const tempId = -Date.now();
      const nowIso = new Date().toISOString();
      const todayDate = nowIso.slice(0, 10);

      const salePayload = {
        nombre: nombre.trim(),
        apellido: (apellido || '').trim(),
        alias: (alias || '').trim(),
        email: '',
        telefono: cleanTel,
        direccion: (direccion || '').trim(),
        documento: cleanDoc,
        genero: genero || 'masculino',
        monto: montoNum,
        currency_code: userCurrency,
        vendedor_id: userId,
        caja_id: cajaAbierta.id,
        plazo_id: matchingPlazoId,
        interes_id: matchingInteresId,
        latitud: latitudStr,
        longitud: longitudStr,
        previous_invoice_id: previousInvoiceId || null,
        fecha: nowIso,
        periodicidad,
        num_cuotas: numCuotas,
        tasa_interes: tasaPorcentaje,
        pago_adelantado: pagoAdelantado,
        foto_documento: uploadedDocPath,
      };

      // 4. Guardar en ventas_pendientes
      await database.executeSql(`CREATE TABLE IF NOT EXISTS ventas_pendientes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        temp_id TEXT UNIQUE,
        payload TEXT,
        estado TEXT DEFAULT 'pendiente',
        created_at TEXT
      )`);
      await database.executeSql(
        `INSERT INTO ventas_pendientes (temp_id, payload, estado, created_at) VALUES (?, ?, 'pendiente', ?)`,
        [String(tempId), JSON.stringify(salePayload), nowIso]
      );

      // 5. Generar cuotas locales según la periodicidad
      const cMonto = Math.floor(totalFactura / numCuotas);
      const cResto = totalFactura - (cMonto * (numCuotas - 1));

      for (let i = 1; i <= numCuotas; i++) {
        const valCuota = (i === numCuotas) ? cResto : cMonto;
        let dVenc = new Date();
        const offset = i;
        if (periodicidad === 'semanal') {
          dVenc.setDate(dVenc.getDate() + (offset * 7));
        } else if (periodicidad === 'mensual') {
          dVenc = addMonths(new Date(), offset);
        } else {
          dVenc.setDate(dVenc.getDate() + offset);
        }
        const y = dVenc.getFullYear();
        const m = String(dVenc.getMonth() + 1).padStart(2, '0');
        const d = String(dVenc.getDate()).padStart(2, '0');
        const fechaVenc = `${y}-${m}-${d}`;
        const isPagadaAdelantada = (i === 1 && pagoAdelantado);

        await database.executeSql(
          `INSERT OR REPLACE INTO cuotas (id, invoice_id, numero, fecha_vencimiento, monto, estado, monto_pagado, currency_code)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `local_cuota_${tempId}_${i}`,
            String(tempId),
            i,
            fechaVenc,
            valCuota,
            isPagadaAdelantada ? 'pagada' : 'pendiente',
            isPagadaAdelantada ? valCuota : 0,
            userCurrency,
          ]
        );
      }

      // 6. Obtener consecutivo tramitado
      const consecutivo = await getAndIncrementConsecutivo(database);
      const saldoInicialFactura = pagoAdelantado ? Math.max(0, totalFactura - valorCuota) : totalFactura;

      // 7. Guardar en SQLite facturas
      await database.executeSql(
        `INSERT OR REPLACE INTO facturas (
          id, nombreUno, apellidoUno, alias, documento, celular, direccion,
          saldo, valorInicial, valorCuota, num_cuotas, cuotasPagas, cuotasVencidas,
          estado, estadoMovil, fecha, idVendedor, usuarioId, paymentTermId, detalles,
          consecutivoTramitado, ordenRuta, latitud, longitud, previous_invoice_id,
          periodicidad, tasa_interes, pago_adelantado, foto_documento_path, currency_code
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'pendiente', 'actualizado', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(tempId),
          nombre.trim(),
          (apellido || '').trim(),
          (alias || '').trim(),
          cleanDoc,
          cleanTel,
          (direccion || '').trim(),
          saldoInicialFactura,
          totalFactura,
          valorCuota,
          String(numCuotas),
          pagoAdelantado ? 1 : 0,
          todayDate,
          userId,
          userId,
          matchingPlazoId,
          JSON.stringify(salePayload),
          consecutivo,
          consecutivo,
          latitudStr,
          longitudStr,
          previousInvoiceId || null,
          periodicidad,
          tasaPorcentaje,
          pagoAdelantado ? 1 : 0,
          uploadedDocPath,
          userCurrency,
        ]
      );

      // 8. Registrar movimiento de venta (egreso de capital prestado)
      const clienteDesc = `${nombre.trim()} ${apellido.trim()}`.trim();
      await database.executeSql(
        `INSERT INTO movimientos (id, descripcion, monto, horaDispositivo, tipo, estadoMovil, idCaja, fecha, idFactura, cliente_nombre, currency_code)
         VALUES (?, ?, ?, ?, 'venta', 'sincronizado', ?, ?, ?, ?, ?)`,
        [
          tempId - 1,
          `Venta: ${clienteDesc} (${cleanDoc})`,
          montoNum,
          nowIso,
          cajaAbierta.id,
          nowIso,
          String(tempId),
          clienteDesc,
          userCurrency,
        ]
      );

      // Descontar capital prestado de la caja
      try {
        await database.executeSql(
          `UPDATE cajas SET saldo_final = COALESCE(saldo_final, 0) - ? WHERE id = ?`,
          [montoNum, cajaAbierta.id]
        );
      } catch (err) {
        console.log('Error actualizando saldo de caja:', err);
      }

      // 9. Si hay Pago Adelantado: asociar movimiento y pago al próximo día de recaudo
      if (pagoAdelantado && valorCuota > 0) {
        const advPagoId = tempId - 2;
        const advDateIso = `${proximoRecaudoStr}T08:00:00.000Z`;

        // Registrar pago imputado al próximo día de recaudo (ya sincronizado vía create_sale)
        await database.executeSql(
          `INSERT OR REPLACE INTO pagos (
            id, tipo, valor, horaDispositivo, idFactura, valorFactura, estadoMovil, nombre, secuencia_pago, idCaja, currency_code
          ) VALUES (?, 'pago_adelantado', ?, ?, ?, ?, 'sincronizado', ?, ?, ?, ?)`,
          [
            advPagoId,
            valorCuota,
            advDateIso,
            String(tempId),
            valorCuota,
            clienteDesc,
            consecutivo,
            cajaAbierta.id,
            userCurrency,
          ]
        );

        // Movimiento informativo con fecha del próximo día de recaudo (ya sincronizado vía create_sale)
        await database.executeSql(
          `INSERT INTO movimientos (id, descripcion, monto, horaDispositivo, tipo, estadoMovil, idCaja, fecha, idFactura, cliente_nombre, currency_code)
           VALUES (?, ?, ?, ?, 'pago', 'sincronizado', ?, ?, ?, ?, ?)`,
          [
            advPagoId,
            `Pago adelantado cuota 1: ${clienteDesc}`,
            valorCuota,
            advDateIso,
            cajaAbierta.id,
            advDateIso,
            String(tempId),
            clienteDesc,
            userCurrency,
          ]
        );
      }

      // 10. Notificar a las demás vistas
      eventBus.emit(EVENTS.CLIENT_CREATED, {
        id: tempId,
        nombre: clienteDesc,
        monto: totalFactura,
      });

      // 11. Sincronizar en segundo plano si hay red
      try {
        SyncWithSupabase(false, () => { });
      } catch (err) {
        console.log('Error disparando sync:', err);
      }

      const mensajeConfirmacion = pagoAdelantado
        ? `El crédito para ${clienteDesc} quedó registrado con la 1ª cuota abonada para el próximo día de recaudo (${proximoRecaudoStr}). Saldo a cobrar: ${FormatMoneyDecimales(saldoInicialFactura, userCurrency)}.`
        : previousInvoiceId
          ? `La renovación de crédito para ${clienteDesc} quedó registrada exitosamente.`
          : `El crédito para ${clienteDesc} quedó registrado exitosamente.`;

      appAlert('¡Venta registrada exitosamente!', mensajeConfirmacion);

      setFormData({
        nombre: '',
        apellido: '',
        alias: '',
        direccion: '',
        telefono: '',
        genero: 'masculino',
        documento: '',
        valor: '',
        numCuotas: '30',
        tasaInteres: '20',
      });
      setFotoDocumento(null);
      setPagoAdelantado(false);
      setPreviousInvoiceId(null);
      setRenewalClientName(null);

      navigation.navigate('Payments');
    } catch (err) {
      console.log('Error guardando venta:', err.message);
      appAlert('Error', err.message || 'No se pudo guardar la venta');
    } finally {
      setSaving(false);
    }
  };

  const filteredPaidClients = useMemo(() => {
    if (!searchRenewText.trim()) return paidClientsList;
    const q = searchRenewText.toLowerCase();
    return paidClientsList.filter(c =>
      (c.nombreUno?.toLowerCase() || '').includes(q) ||
      (c.apellidoUno?.toLowerCase() || '').includes(q) ||
      (c.documento?.toLowerCase() || '').includes(q)
    );
  }, [paidClientsList, searchRenewText]);

  // Cuota label según periodicidad
  const cuotasLabel = useMemo(() => {
    if (periodicidad === 'semanal') return t('create_sale.installments_weeks');
    if (periodicidad === 'mensual') return t('create_sale.installments_months');
    return t('create_sale.installments_days');
  }, [periodicidad, t]);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <AppBackground />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <Animated.View style={{ opacity: fade }}>
            {/* Header / Boton Renovacion */}
            <View style={styles.topBar}>
              <UserHeaderBadge variant="pill" />
              <TouchableOpacity
                style={styles.renewBtn}
                onPress={() => {
                  if (isReadOnly) {
                    appAlert(
                      'Modo Solo Lectura',
                      'No es posible renovar créditos en modo solo lectura por pago de suscripción pendiente.'
                    );
                    return;
                  }
                  setShowRenewModal(true);
                }}
              >
                <Icon name="history" size={13} color="#EE272D" />
                <Text style={styles.renewBtnText}>{t('create_sale.renew_paid_credit')}</Text>
              </TouchableOpacity>
            </View>

            <BillingAlertBanner style={{ marginHorizontal: 0, marginBottom: 12 }} />

            {/* Banner si esta renovando */}
            {previousInvoiceId && (
              <View style={styles.renewalBanner}>
                <View style={styles.renewalBannerIcon}>
                  <Icon name="refresh" size={14} color="#EE272D" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.renewalBannerTitle}>{t('create_sale.renewing_credit')}</Text>
                  <Text style={styles.renewalBannerSub}>{renewalClientName} (Doc: {formData.documento})</Text>
                </View>
                <TouchableOpacity onPress={handleClearRenewal} style={styles.renewalClearBtn}>
                  <Icon name="times" size={14} color="#667085" />
                </TouchableOpacity>
              </View>
            )}

            <Text style={styles.pageTitle}>{previousInvoiceId ? t('create_sale.renew_title') : t('create_sale.create_title')}</Text>
            <Text style={styles.pageSub}>
              {previousInvoiceId
                ? 'Los datos personales fueron precargados del crédito anterior. Define el nuevo monto, plazo e interés.'
                : 'Completa los datos. El cliente y la factura se crean transaccionalmente.'}
            </Text>

            {/* Seccion 1: Informacion Personal */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={[styles.sectionIcon, { backgroundColor: '#FEF2F2' }]}>
                  <Icon name="user" size={14} color="#EE272D" />
                </View>
                <Text style={styles.sectionTitle}>{t('create_sale.personal_info')}</Text>
              </View>

              <FormField
                label={t('create_sale.first_name_req')}
                value={formData.nombre}
                onChangeText={t => handleChange('nombre', t)}
                placeholder="Ej. Carlos"
                icon="user"
                editable={!previousInvoiceId}
              />
              <FormField
                label={t('create_sale.last_name_req')}
                value={formData.apellido}
                onChangeText={t => handleChange('apellido', t)}
                placeholder="Ej. Ramírez"
                icon="user-o"
                editable={!previousInvoiceId}
              />
              <FormField
                label={t('create_sale.alias')}
                value={formData.alias}
                onChangeText={t => handleChange('alias', t)}
                placeholder="Ej. carlosr"
                icon="star-o"
              />

              <Text style={styles.fieldLabel}>{t('create_sale.gender')}</Text>
              <AnimatedSegmentedControl
                options={[
                  { key: 'masculino', label: t('create_sale.male') },
                  { key: 'femenino', label: t('create_sale.female') },
                ]}
                selectedKey={formData.genero || 'masculino'}
                onChange={handleGeneroChange}
              />
            </View>

            {/* Seccion 2: Contacto, Documento y Fotografía */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={[styles.sectionIcon, { backgroundColor: '#ECFDF5' }]}>
                  <Icon name="map-marker" size={14} color="#10B981" />
                </View>
                <Text style={styles.sectionTitle}>{t('create_sale.contact_document')}</Text>
              </View>

              <FormField
                label={t('create_sale.address_req')}
                value={formData.direccion}
                onChangeText={t => handleChange('direccion', t)}
                placeholder="Calle 123 #45-67"
                icon="home"
              />
              <FormField
                label={t('create_sale.phone_req')}
                value={formData.telefono}
                onChangeText={t => handleChange('telefono', t)}
                placeholder="Ej. 3112345678"
                keyboardType="phone-pad"
                icon="phone"
                maxLength={12}
                hint={`${cleanTel.length}/12`}
                error={telError}
              />
              <FormField
                label={t('create_sale.document_req')}
                value={formData.documento}
                onChangeText={t => handleChange('documento', t)}
                placeholder="CC / NIT"
                keyboardType="numeric"
                icon="id-card"
                maxLength={12}
                hint={`${cleanDoc.length}/12`}
                error={docError}
                editable={!previousInvoiceId}
              />

              {castigadoBlocked && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: '#FEF2F2',
                    borderWidth: 1,
                    borderColor: '#FECACA',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    marginBottom: 10,
                    gap: 8,
                  }}
                >
                  <Icon name="ban" size={14} color="#DC2626" />
                  <Text style={{ flex: 1, fontSize: 12, color: '#991B1B', fontWeight: '700', lineHeight: 16 }}>
                    Cliente bloqueado: {castigadoBlocked.clientName} (Doc. {castigadoBlocked.documento}) tiene cartera castigada en la organización. Solo el administrador puede habilitarlo.
                  </Text>
                </View>
              )}

              {activePortfolioWarning && (
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    backgroundColor: '#FFFBEB',
                    borderWidth: 1,
                    borderColor: '#FDE68A',
                    borderRadius: 10,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    marginBottom: 10,
                    gap: 8,
                  }}
                >
                  <Icon name="exclamation-triangle" size={14} color="#D97706" />
                  <Text style={{ flex: 1, fontSize: 12, color: '#92400E', fontWeight: '600', lineHeight: 16 }}>
                    Cartera activa: {activePortfolioWarning.clientName} tiene {activePortfolioWarning.count} crédito(s) con saldo de{' '}
                    {FormatMoneyDecimales(activePortfolioWarning.totalSaldo, userCurrency)}.
                  </Text>
                </View>
              )}

              {/* Fotografía del Documento de Identidad (Requisito 7) */}
              <Text style={[styles.fieldLabel, { marginTop: 4 }]}>{t('create_sale.id_photo')}</Text>
              <View style={styles.photoContainer}>
                {fotoDocumento?.uri ? (
                  <View style={styles.photoPreviewRow}>
                    <TouchableOpacity
                      onPress={() => setPreviewDocModal(true)}
                      style={styles.photoThumbnailWrap}
                    >
                      <Image source={{ uri: fotoDocumento.uri }} style={styles.photoThumbnail} />
                      <View style={styles.zoomBadge}>
                        <Icon name="search-plus" size={12} color="#fff" />
                      </View>
                    </TouchableOpacity>
                    <View style={{ flex: 1, gap: 6 }}>
                      <Text style={styles.photoFileName} numberOfLines={1}>
                        {fotoDocumento.fileName || 'Foto documento adjunta'}
                      </Text>
                      <View style={{ flexDirection: 'row', gap: 8 }}>
                        <TouchableOpacity
                          style={styles.photoActionBtn}
                          onPress={handleTakeDocPhoto}
                        >
                          <Icon name="camera" size={12} color="#EE272D" />
                          <Text style={styles.photoActionText}>{t('create_sale.change_photo')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.photoActionBtn, { borderColor: '#FECACA', backgroundColor: '#FEF2F2' }]}
                          onPress={() => setFotoDocumento(null)}
                        >
                          <Icon name="trash" size={12} color="#EE272D" />
                          <Text style={[styles.photoActionText, { color: '#EE272D' }]}>{t('create_sale.remove_photo')}</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.photoEmptyRow}>
                    <TouchableOpacity
                      style={styles.photoPickerBtn}
                      onPress={handleTakeDocPhoto}
                    >
                      <Icon name="camera" size={18} color="#EE272D" />
                      <Text style={styles.photoPickerBtnText}>{t('create_sale.take_photo')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.photoPickerBtn, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}
                      onPress={handlePickDocGallery}
                    >
                      <Icon name="image" size={18} color="#059669" />
                      <Text style={[styles.photoPickerBtnText, { color: '#059669' }]}>{t('create_sale.gallery')}</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            </View>

            {/* Seccion 3: Condiciones del Credito */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <View style={[styles.sectionIcon, { backgroundColor: '#FFFBEB' }]}>
                  <Icon name="money" size={14} color="#F59E0B" />
                </View>
                <Text style={styles.sectionTitle}>{t('create_sale.sale_conditions')}</Text>
              </View>

              <FormField
                label={t('create_sale.capital_to_lend')}
                value={formData.valor}
                onChangeText={t => handleChange('valor', t)}
                onBlur={() => {
                  if (formData.valor) {
                    handleChange('valor', formatMoneyInput(formData.valor, userCurrency, { forceDecimals: true }));
                  }
                }}
                placeholder={`${getCurrencySymbol(userCurrency)} ${getCurrencyDecimals(userCurrency) > 0 ? '0.00' : '0'}`}
                keyboardType="numeric"
              />

              {/* Selector de Periodicidad (Requisito 5.1: Diario por defecto) */}
              <Text style={styles.fieldLabel}>{t('create_sale.collection_periodicity')}</Text>
              <AnimatedSegmentedControl
                options={[
                  { key: 'diario', label: t('create_sale.daily') },
                  { key: 'semanal', label: t('create_sale.weekly') },
                  { key: 'mensual', label: t('create_sale.monthly') },
                ]}
                selectedKey={periodicidad}
                onChange={(p) => setPeriodicidad(p)}
              />

              {/* Accesos rápidos para Plazo (Solo para modalidad diaria: 24, 30, 45) */}
              <View style={styles.quickLabelRow}>
                <Text style={styles.fieldLabel}>{cuotasLabel}</Text>
                {periodicidad === 'diario' && (
                  <View style={styles.quickButtonsRow}>
                    {[24, 30, 45].map(q => {
                      const isSelected = String(formData.numCuotas) === String(q);
                      return (
                        <TouchableOpacity
                          key={q}
                          style={[styles.quickBtn, isSelected && styles.quickBtnActive]}
                          onPress={() => handleSelectQuickCuotas(q)}
                        >
                          <Text style={[styles.quickBtnText, isSelected && styles.quickBtnTextActive]}>
                            {q}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
              </View>

              {/* Campo numérico editable para cantidad de pagos (1 a 90) */}
              <View style={[styles.inputWrap, cuotasError ? styles.inputWrapError : null]}>
                <Icon name="calendar" size={14} color="#667085" style={{ marginRight: 8 }} />
                <TextInput
                  value={formData.numCuotas}
                  onChangeText={t => handleChange('numCuotas', t)}
                  placeholder="1 a 90 cuotas"
                  placeholderTextColor="#98A2B3"
                  style={styles.input}
                  keyboardType="numeric"
                  maxLength={2}
                />
              </View>
              {cuotasError ? <Text style={styles.errorText}>{cuotasError}</Text> : null}

              {/* Accesos rápidos para Interés (Requisito 4.1 y 6: 10%, 15%, 20%) */}
              <View style={[styles.quickLabelRow, { marginTop: 14 }]}>
                <Text style={styles.fieldLabel}>{t('create_sale.interest_rate')}</Text>
                <View style={styles.quickButtonsRow}>
                  {[10, 15, 20].map(intVal => {
                    const isSelected = String(formData.tasaInteres) === String(intVal);
                    return (
                      <TouchableOpacity
                        key={intVal}
                        style={[styles.quickBtn, isSelected && styles.quickBtnActive]}
                        onPress={() => handleSelectQuickInteres(intVal)}
                      >
                        <Text style={[styles.quickBtnText, isSelected && styles.quickBtnTextActive]}>
                          {intVal}%
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>

              {/* Campo numérico editable para tasa de interés */}
              <View style={[styles.inputWrap, interesError ? styles.inputWrapError : null]}>
                <Icon name="percent" size={14} color="#667085" style={{ marginRight: 8 }} />
                <TextInput
                  value={formData.tasaInteres}
                  onChangeText={t => handleChange('tasaInteres', t)}
                  placeholder="Ej. 20"
                  placeholderTextColor="#98A2B3"
                  style={styles.input}
                  keyboardType="numeric"
                  maxLength={5}
                />
              </View>
              {interesError ? <Text style={styles.errorText}>{interesError}</Text> : null}

              {/* Switch de Pago Adelantado (Requisito 8: Off por defecto) */}
              <View style={styles.advanceRow}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Icon name="check-square-o" size={15} color={pagoAdelantado ? '#EE272D' : '#98A2B3'} />
                    <Text style={styles.advanceTitle}>{t('create_sale.advance_payment')}</Text>
                  </View>
                  <Text style={styles.advanceSub}>
                    {t('create_sale.advance_payment_desc')}
                  </Text>
                </View>
                <Switch
                  value={pagoAdelantado}
                  onValueChange={setPagoAdelantado}
                  trackColor={{ false: '#EAECF0', true: '#EE272D' }}
                  thumbColor="#FFFFFF"
                />
              </View>
            </View>

            {/* Resumen de la Cuota Estimada */}
            {quoteSummary ? (
              <View style={styles.quoteCard}>
                <View style={styles.quoteHeader}>
                  <View style={styles.quoteTitleRow}>
                    <Icon name="calculator" size={15} color="#EE272D" />
                    <Text style={styles.quoteTitle}>{t('create_sale.quote_preview')}</Text>
                  </View>
                  <View style={styles.estimateBadge}>
                    <Text style={styles.estimateBadgeText}>{periodicidad.toUpperCase()}</Text>
                  </View>
                </View>

                <View style={styles.quoteDivider} />

                <View style={styles.quoteRow}>
                  <Text style={styles.quoteLabel}>{t('create_sale.requested_capital')}</Text>
                  <Text style={styles.quoteValue}>{FormatMoneyDecimales(quoteSummary.capital, userCurrency)}</Text>
                </View>
                <View style={styles.quoteRow}>
                  <Text style={styles.quoteLabel}>{t('create_sale.estimated_interest', { rate: quoteSummary.tasaPorcentaje })}</Text>
                  <Text style={styles.quoteValue}>+ {FormatMoneyDecimales(quoteSummary.montoInteres, userCurrency)}</Text>
                </View>
                <View style={styles.quoteRow}>
                  <Text style={styles.quoteLabel}>{t('create_sale.total_credit')}</Text>
                  <Text style={[styles.quoteValue, { fontWeight: '700' }]}>{FormatMoneyDecimales(quoteSummary.totalFactura, userCurrency)}</Text>
                </View>
                <View style={styles.quoteRow}>
                  <Text style={styles.quoteLabel}>{t('create_sale.term_and_periodicity')}</Text>
                  <Text style={styles.quoteValue}>{quoteSummary.numCuotas} cuotas ({periodicidad})</Text>
                </View>

                {pagoAdelantado && (
                  <View style={styles.quoteAdvanceBox}>
                    <Icon name="info-circle" size={13} color="#B45309" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.quoteAdvanceTitle}>Pago adelantado activo</Text>
                      <Text style={styles.quoteAdvanceSub}>
                        Se cobrará la 1ª cuota de {FormatMoneyDecimales(quoteSummary.valorCuota, userCurrency)} asignada al próximo día de recaudo ({quoteSummary.proximoRecaudoStr}). Saldo a deber: {FormatMoneyDecimales(quoteSummary.saldoInicial, userCurrency)}.
                      </Text>
                    </View>
                  </View>
                )}

                <View style={styles.quoteResultBox}>
                  <Text style={styles.quoteResultLabel}>{t('create_sale.quote_to_pay', { periodicity: periodicidad })}</Text>
                  <Text style={styles.quoteResultAmount}>{FormatMoneyDecimales(quoteSummary.valorCuota, userCurrency)}</Text>
                  <Text style={styles.quoteResultSub}>{t('create_sale.calculated_quotas', { count: quoteSummary.numCuotas })}</Text>
                </View>

                <Text style={styles.quoteFootnote}>
                  {t('create_sale.quote_footnote')}
                </Text>
              </View>
            ) : null}

            {/* Boton Guardar */}
            <AppleButton
              title={saving ? t('create_sale.saving') : previousInvoiceId ? t('create_sale.save_renewal') : t('create_sale.save_sale')}
              onPress={handleSubmit}
              loading={saving}
              disabled={!isFormValid || saving}
              style={{ marginTop: 12 }}
            />

            {!isFormValid && (
              <Text style={styles.hint}>
                {!cleanTel || cleanTel.length < 10
                  ? 'Ingresa un teléfono válido de 10 a 12 dígitos'
                  : !cleanDoc || cleanDoc.length < 6
                    ? 'Ingresa un documento válido de 6 a 12 caracteres'
                    : !parseMoneyToNumeric(formData.valor)
                      ? 'Ingresa el capital a prestar'
                      : cuotasError
                        ? cuotasError
                        : interesError
                          ? interesError
                          : 'Completa todos los campos obligatorios (*) para continuar'}
              </Text>
            )}
          </Animated.View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Modal Preview Documento */}
      <EvidencePreviewModal
        visible={previewDocModal}
        onClose={() => setPreviewDocModal(false)}
        title="Documento de Identidad"
        imageUri={fotoDocumento?.uri}
        onTakePhoto={handleTakeDocPhoto}
        onPickGallery={handlePickDocGallery}
        onRemovePhoto={() => {
          setFotoDocumento(null);
          setPreviewDocModal(false);
        }}
      />

      {/* Modal Clientes para Renovacion */}
      <Modal visible={showRenewModal} animationType="slide" transparent onRequestClose={() => setShowRenewModal(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('create_sale.select_client_for_renewal')}</Text>
              <TouchableOpacity onPress={() => setShowRenewModal(false)} style={styles.modalCloseBtn}>
                <Icon name="times" size={16} color={apple.colors.secondaryLabel} />
              </TouchableOpacity>
            </View>

            <View style={styles.searchWrapModal}>
              <Icon name="search" size={13} color={apple.colors.tertiaryLabel} />
              <TextInput
                style={styles.searchInputModal}
                placeholder={t('create_sale.search_client_for_renewal')}
                placeholderTextColor={apple.colors.tertiaryLabel}
                value={searchRenewText}
                onChangeText={setSearchRenewText}
              />
            </View>

            <FlatList
              data={filteredPaidClients}
              keyExtractor={item => String(item.id)}
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.paidClientItem}
                  onPress={() => handleSelectRenewalClient(item)}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.paidClientName}>{item.nombreUno} {item.apellidoUno}</Text>
                    <Text style={styles.paidClientSub}>Doc: {item.documento} · Tel: {item.celular || 'Sin teléfono'}</Text>
                    {item.alias ? <Text style={styles.paidClientDir}>Alias: {item.alias}</Text> : null}
                  </View>
                  <View style={styles.paidClientAction}>
                    <Text style={styles.paidClientActionText}>{t('create_sale.renew')}</Text>
                    <Icon name="chevron-right" size={11} color={apple.colors.blue} />
                  </View>
                </TouchableOpacity>
              )}
              ListEmptyComponent={
                <View style={styles.emptyRenewWrap}>
                  <Icon name="check-circle" size={32} color={apple.colors.tertiaryLabel} />
                  <Text style={styles.emptyRenewTitle}>{t('create_sale.no_paid_clients')}</Text>
                  <Text style={styles.emptyRenewSub}>{t('create_sale.no_paid_clients_desc')}</Text>
                </View>
              }
            />
          </View>
        </View>
      </Modal>

      {/* Modal de Autorización por Límite de Venta (Online / Token Offline) */}
      <SaleAuthModal
        visible={saleAuthModal.visible}
        saleParams={saleAuthModal.saleParams}
        onClose={() => setSaleAuthModal({ visible: false, saleParams: null })}
        onAuthorized={(authData) => {
          authBypassRef.current = authData;
          setSaleAuthModal({ visible: false, saleParams: null });
          handleSubmit(true);
        }}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },
  scroll: { padding: 16, paddingBottom: 120 },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 },
  renewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: 'rgba(254, 242, 242, 0.90)',
    borderWidth: 1,
    borderColor: '#FECACA',
    ...Platform.select({
      android: { elevation: 0 },
    }),
  },
  renewBtnText: { fontSize: 13, fontWeight: '700', color: '#EE272D' },
  renewalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(254, 242, 242, 0.90)',
    padding: 12,
    borderRadius: 12,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: '#FECACA',
    gap: 10,
    ...Platform.select({
      android: { elevation: 0 },
    }),
  },
  renewalBannerIcon: { width: 30, height: 30, borderRadius: 15, backgroundColor: '#FEE2E2', alignItems: 'center', justifyContent: 'center' },
  renewalBannerTitle: { fontSize: 13, fontWeight: '800', color: '#EE272D' },
  renewalBannerSub: { fontSize: 12, color: '#667085', marginTop: 1 },
  renewalClearBtn: { padding: 6 },
  pageTitle: { fontSize: 22, fontWeight: '800', color: '#1E1E1F', letterSpacing: -0.3 },
  pageSub: { fontSize: 13, color: '#667085', marginTop: 4, marginBottom: 16, lineHeight: 18 },
  section: {
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    borderRadius: 14,
    overflow: 'hidden',
    padding: 16,
    marginBottom: 16,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
    ...Platform.select({
      ios: { shadowColor: '#101828', shadowOpacity: 0.04, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
      android: { elevation: 0 },
    }),
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 },
  sectionIcon: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: '#1E1E1F' },
  field: { marginBottom: 14 },
  fieldLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  fieldLabel: { fontSize: 13, fontWeight: '700', color: '#1E1E1F' },
  fieldCounter: { fontSize: 11, color: '#98A2B3', fontWeight: '500' },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8F9FA',
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#EAECF0',
    paddingHorizontal: 12,
    height: 44,
  },
  inputWrapError: { borderColor: '#EE272D' },
  inputWrapDisabled: { backgroundColor: '#F1F3F7', opacity: 0.8 },
  input: { flex: 1, fontSize: 14, color: '#1E1E1F' },
  errorText: { fontSize: 11, color: '#EE272D', marginTop: 4, fontWeight: '600' },
  segment: {
    flexDirection: 'row',
    backgroundColor: '#F1F3F7',
    borderRadius: 12,
    overflow: 'hidden',
    padding: 4,
    gap: 4,
    marginBottom: 12,
  },
  segmentOpt: {
    flex: 1,
    paddingVertical: 9,
    alignItems: 'center',
    borderRadius: 10,
    backgroundColor: 'transparent',
    overflow: 'hidden',
  },
  segmentOptActive: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EAECF0',
    overflow: 'hidden',
    ...Platform.select({
      ios: { shadowColor: '#101828', shadowOpacity: 0.06, shadowRadius: 3, shadowOffset: { width: 0, height: 1 } },
      android: { elevation: 0 },
    }),
  },
  segmentText: { fontSize: 13, fontWeight: '600', color: '#667085' },
  segmentTextActive: { color: '#EE272D', fontWeight: '800' },
  hint: { fontSize: 12, color: '#667085', textAlign: 'center', marginTop: 10 },

  // Quick access buttons (Requisito 4)
  quickLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  quickButtonsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  quickBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#F1F3F7',
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  quickBtnActive: {
    backgroundColor: '#FEF2F2',
    borderColor: '#EE272D',
  },
  quickBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#667085',
  },
  quickBtnTextActive: {
    color: '#EE272D',
    fontWeight: '800',
  },

  // Document photo styles (Requisito 7)
  photoContainer: {
    marginTop: 6,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#EAECF0',
    borderRadius: 12,
    padding: 12,
    backgroundColor: '#F8F9FA',
  },
  photoEmptyRow: {
    flexDirection: 'row',
    gap: 10,
  },
  photoPickerBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#EAECF0',
    ...Platform.select({
      android: { elevation: 0 },
    }),
  },
  photoPickerBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E1E1F',
  },
  photoPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  photoThumbnailWrap: {
    width: 60,
    height: 60,
    borderRadius: 10,
    overflow: 'hidden',
    position: 'relative',
    borderWidth: 1,
    borderColor: '#EAECF0',
  },
  photoThumbnail: {
    width: '100%',
    height: '100%',
  },
  zoomBadge: {
    position: 'absolute',
    bottom: 2,
    right: 2,
    backgroundColor: 'rgba(30,30,31,0.7)',
    borderRadius: 6,
    padding: 2,
  },
  photoFileName: {
    fontSize: 13,
    fontWeight: '700',
    color: '#1E1E1F',
  },
  photoActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#EAECF0',
    backgroundColor: '#FFFFFF',
  },
  photoActionText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#EE272D',
  },

  // Advance Payment Switch (Requisito 8)
  advanceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#F2F4F7',
  },
  advanceTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1E1E1F',
  },
  advanceSub: {
    fontSize: 12,
    color: '#667085',
    marginTop: 2,
    lineHeight: 16,
  },

  // Quote preview card
  quoteCard: {
    backgroundColor: 'rgba(255, 255, 255, 0.88)',
    borderRadius: 14,
    overflow: 'hidden',
    padding: 16,
    marginBottom: 16,
    borderWidth: 1.2,
    borderColor: 'rgba(216, 220, 228, 0.85)',
    ...Platform.select({
      ios: { shadowColor: '#101828', shadowOpacity: 0.04, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
      android: { elevation: 0 },
    }),
  },
  quoteHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  quoteTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  quoteTitle: { fontSize: 15, fontWeight: '800', color: '#1E1E1F' },
  estimateBadge: {
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  estimateBadgeText: { fontSize: 11, fontWeight: '800', color: '#EE272D' },
  quoteDivider: { height: 1, backgroundColor: '#EAECF0', marginVertical: 12 },
  quoteRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  quoteLabel: { fontSize: 13, color: '#667085', fontWeight: '500' },
  quoteValue: { fontSize: 13, fontWeight: '700', color: '#1E1E1F' },
  quoteAdvanceBox: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: '#FFFBEB',
    padding: 10,
    borderRadius: 10,
    marginVertical: 8,
    borderWidth: 1,
    borderColor: '#FDE68A',
  },
  quoteAdvanceTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: '#92400E',
  },
  quoteAdvanceSub: {
    fontSize: 11,
    color: '#B45309',
    marginTop: 1,
    lineHeight: 15,
  },
  quoteResultBox: {
    backgroundColor: '#ECFDF5',
    borderWidth: 1,
    borderColor: '#A7F3D0',
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 6,
  },
  quoteResultLabel: { fontSize: 12, fontWeight: '700', color: '#065F46', textTransform: 'uppercase', letterSpacing: 0.5 },
  quoteResultAmount: { fontSize: 26, fontWeight: '900', color: '#047857', marginVertical: 2 },
  quoteResultSub: { fontSize: 12, color: '#059669', fontWeight: '600' },
  quoteFootnote: { fontSize: 11, color: '#98A2B3', textAlign: 'center', marginTop: 4, fontStyle: 'italic' },

  // Modal Renovacion
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' },
  modalContent: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
    maxHeight: '80%',
    borderWidth: 1,
    borderColor: '#EAECF0',
    ...Platform.select({
      android: { elevation: 0 },
    }),
  },
  modalHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  modalTitle: { fontSize: 17, fontWeight: '800', color: '#1E1E1F' },
  modalCloseBtn: { padding: 4 },
  searchWrapModal: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8F9FA',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#EAECF0',
    paddingHorizontal: 12,
    height: 42,
    marginBottom: 10,
    gap: 8,
  },
  searchInputModal: { flex: 1, fontSize: 14, color: '#1E1E1F' },
  paidClientItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderColor: '#EAECF0',
    gap: 12,
  },
  paidClientName: { fontSize: 14, fontWeight: '700', color: '#1E1E1F' },
  paidClientSub: { fontSize: 12, color: '#667085', marginTop: 2 },
  paidClientDir: { fontSize: 11, color: '#98A2B3', marginTop: 1 },
  paidClientAction: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  paidClientActionText: { fontSize: 13, fontWeight: '700', color: '#EE272D' },
  emptyRenewWrap: { alignItems: 'center', paddingVertical: 40 },
  emptyRenewTitle: { fontSize: 14, fontWeight: '700', color: '#667085', marginTop: 10 },
  emptyRenewSub: { fontSize: 12, color: '#98A2B3', textAlign: 'center', marginTop: 4, paddingHorizontal: 20 },
});

export default CrearCliente;
