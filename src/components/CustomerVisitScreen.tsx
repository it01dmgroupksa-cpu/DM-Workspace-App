import React, {useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {CameraView, useCameraPermissions} from 'expo-camera';
import * as Location from 'expo-location';
import {WebView} from 'react-native-webview';
import RNBlobUtil from 'react-native-blob-util';
import Svg, {Circle, G, Path, Text as SvgText} from 'react-native-svg';
import {useIsFocused, useNavigation} from '@react-navigation/native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {EmployeeContext} from '../context/EmployeeContext';
import {useMaybeMessenger} from '../messenger/store';
import {addressOf} from '../messenger/location';
import {sendCollectionVisit} from '../messenger/api';
import {BRAND_BLUE} from './AppShell';
import {
  getEmployeeUser,
  getSalesPersonOf,
  getVisitCustomers,
  saveCustomerVisit,
} from '../../api';
import {mapTiles, type MapTile} from '../visits/mapTiles';
import {STAMP_HTML} from '../visits/stampHtml';
import {
  collectionCaption,
  managerFrom,
  metresBetween,
  stampLines,
  visitCaption,
  visitFileName,
  type Fix,
} from '../visits/visitStamp';

// Sidebar > Customer Visit Photo (Salesman role). The camera with the time, coordinates,
// heading, address and altitude on it, a faded map in the corner and a compass; the photo
// is stamped with all of that, the salesman picks one of his customers, and it goes to his
// manager (ERP "reports to") in Durar Messenger, with an ERP "Customer Visit Image" entry.

// isNew: a customer the salesman visited who is not in ERP (or not in his list) yet. Then
// name is empty, customer_name is what he typed, and phone is optional.
type Customer = {name: string; customer_name: string; isNew?: boolean; phone?: string};
type Manager = {user: string; name: string};
type Shot = {
  uri: string; // the stamped JPEG in the cache folder
  base64: string;
  size: number;
  at: Date;
  fix: Fix;
  heading: number | null;
  address: string;
};

const PREVIEW_MAP = 170;
const pad = (n: number) => String(n).padStart(2, '0');
const erpTime = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())}`;
// "100001 - Sami Ahmed Saleh" -> "Sami Ahmed Saleh"
const employeeLabel = (id: string) => id.replace(/^\s*\d+\s*-\s*/, '').trim() || id;

// kind="collection": Sidebar > Collection Visit Photo for the collection team. The same camera and
// stamp; any customer (searched); an ERP "Collection Visit Image"; and the panel posts the photo,
// as Durar Assistant, to the collection team leader's group and the finance manager's group (not to a manager).
export function CollectionVisitScreen() {
  return <CustomerVisitScreen kind="collection" />;
}

export default function CustomerVisitScreen({kind = 'customer'}: {kind?: 'customer' | 'collection'}) {
  const collection = kind === 'collection';
  const TITLE = collection ? 'Collection visit' : 'Customer visit';
  const focused = useIsFocused();
  const navigation = useNavigation<any>();
  const {employeeDetails} = useContext(EmployeeContext) as any;
  const messenger = useMaybeMessenger();
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);

  const [stage, setStage] = useState<'camera' | 'stamping' | 'review' | 'sending'>('camera');
  const [fix, setFix] = useState<Fix | null>(null);
  const [locError, setLocError] = useState('');
  const [heading, setHeading] = useState<number | null>(null);
  const [address, setAddress] = useState('');
  const [tiles, setTiles] = useState<MapTile[]>([]);
  const [now, setNow] = useState(new Date());
  const [shot, setShot] = useState<Shot | null>(null);
  const pending = useRef<{photo: string; at: Date; fix: Fix; heading: number | null; address: string; tiles: MapTile[]} | null>(null);
  const web = useRef<WebView>(null);
  const stamperReady = useRef(false);
  // The photo goes to the stamping page once both are there: the page can load before the
  // camera has finished, or after.
  function handOver() {
    const p = pending.current;
    if (!p || !stamperReady.current || !p.photo) return;
    web.current?.postMessage(
      JSON.stringify({
        type: 'stamp',
        photo: p.photo,
        tiles: p.tiles,
        lines: stampLines(p.fix, p.at, p.heading, p.address),
        heading: p.heading,
      }),
    );
    p.photo = ''; // sent: never twice, and the big string can go
  }

  const [salesPerson, setSalesPerson] = useState<string | null | undefined>(undefined);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState('');
  const [manager, setManager] = useState<Manager | null | undefined>(undefined);

  const live = focused && stage === 'camera';

  // Where the phone is, while the camera is open.
  const lastLookup = useRef<{lat: number; lng: number} | null>(null);
  useEffect(() => {
    if (!live) return;
    let sub: Location.LocationSubscription | null = null;
    let headingSub: Location.LocationSubscription | null = null;
    let stopped = false;
    (async () => {
      const {status} = await Location.requestForegroundPermissionsAsync().catch(() => ({status: 'denied'}));
      if (stopped) return;
      if (status !== 'granted') {
        setLocError('Location permission is needed for visit photos. Allow it in Settings.');
        return;
      }
      setLocError('');
      sub = await Location.watchPositionAsync(
        {accuracy: Location.Accuracy.High, timeInterval: 3000, distanceInterval: 3},
        p =>
          setFix({
            lat: p.coords.latitude,
            lng: p.coords.longitude,
            accuracy: p.coords.accuracy,
            altitude: p.coords.altitude,
          }),
      ).catch(() => {
        setLocError('Location not found. Turn on location services.');
        return null;
      });
      let last = -999;
      headingSub = await Location.watchHeadingAsync(h => {
        const v = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
        if (Math.abs(v - last) >= 2) {
          last = v;
          setHeading(v);
        }
      }).catch(() => null);
      if (stopped) {
        sub?.remove();
        headingSub?.remove();
      }
    })();
    return () => {
      stopped = true;
      sub?.remove();
      headingSub?.remove();
    };
  }, [live]);

  // The clock on the preview.
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, [live]);

  // Map and address again after moving 40 m.
  useEffect(() => {
    if (!fix) return;
    const before = lastLookup.current;
    if (before && metresBetween(before, fix) < 40) return;
    lastLookup.current = {lat: fix.lat, lng: fix.lng};
    mapTiles(fix.lat, fix.lng, PREVIEW_MAP).then(setTiles, () => {});
    Location.reverseGeocodeAsync({latitude: fix.lat, longitude: fix.lng})
      .then(([found]) => setAddress(addressOf(found as any)))
      .catch(() => {});
  }, [fix]);

  // His customers and his manager, once.
  useEffect(() => {
    if (!focused || !employeeDetails?.name || salesPerson !== undefined) return;
    if (collection) return setSalesPerson(null); // a collector searches any customer
    getSalesPersonOf(employeeDetails.name)
      .then(async sp => {
        setSalesPerson(sp);
        if (sp) setCustomers(await getVisitCustomers({salesPerson: sp}));
      })
      .catch(() => setSalesPerson(null));
  }, [focused, employeeDetails?.name, salesPerson, collection]);

  useEffect(() => {
    if (!focused || manager !== undefined) return;
    if (collection) return setManager({user: '', name: 'the collection groups'}); // the panel picks the groups
    const reportsTo: string = employeeDetails?.reports_to || '';
    if (!reportsTo) {
      setManager(null);
      return;
    }
    (async () => {
      if (messenger) {
        await messenger.loadDirectory().catch(() => {});
        const found = managerFrom(reportsTo, messenger.people.values());
        if (found) return setManager(found);
      }
      const user = await getEmployeeUser(reportsTo).catch(() => null);
      setManager(user ? {user, name: messenger?.people.get(user)?.name || employeeLabel(reportsTo)} : null);
    })();
  }, [focused, manager, messenger, employeeDetails?.reports_to, collection]);

  const lines = useMemo(
    () => (fix ? stampLines(fix, now, heading, address) : []),
    [fix, now, heading, address],
  );

  async function takePhoto() {
    if (!camera.current || stage !== 'camera') return;
    if (!fix) {
      Alert.alert(TITLE, locError || 'Waiting for your location. Try again in a moment.');
      return;
    }
    const at = new Date();
    const frozen = {fix, heading, address, tiles: await mapTiles(fix.lat, fix.lng).catch(() => [])};
    stamperReady.current = false;
    setStage('stamping');
    try {
      const pic = await camera.current.takePictureAsync({quality: 0.8, base64: true, exif: false});
      if (!pic?.base64) throw new Error('No photo');
      pending.current = {photo: `data:image/jpeg;base64,${pic.base64}`, at, ...frozen};
      handOver();
    } catch {
      setStage('camera');
      Alert.alert(TITLE, 'The photo could not be taken. Try again.');
    }
  }

  async function fromStamper(raw: string) {
    let m: any;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    const p = pending.current;
    if (m.type === 'ready') {
      stamperReady.current = true;
      handOver();
    } else if (m.type === 'done' && p) {
      try {
        const data: string = m.data;
        const base64 = data.slice(data.indexOf(',') + 1);
        const path = `${RNBlobUtil.fs.dirs.CacheDir}/visit-${Date.now()}.jpg`;
        await RNBlobUtil.fs.writeFile(path, base64, 'base64');
        const size = Number((await RNBlobUtil.fs.stat(path)).size) || 0;
        setShot({uri: 'file://' + path, base64, size, at: p.at, fix: p.fix, heading: p.heading, address: p.address});
        pending.current = null;
        setStage('review');
      } catch {
        pending.current = null;
        setStage('camera');
        Alert.alert(TITLE, 'The photo could not be saved. Try again.');
      }
    } else if (m.type === 'error') {
      pending.current = null;
      setStage('camera');
      Alert.alert(TITLE, 'The photo could not be stamped. Try again.');
    }
  }

  const retake = useCallback(() => {
    if (shot) RNBlobUtil.fs.unlink(shot.uri.replace(/^file:\/\//, '')).catch(() => {});
    setShot(null);
    setCustomer(null);
    setNote('');
    setStage('camera');
  }, [shot]);

  async function saveInErp(s: Shot, c: Customer, mgr: Manager) {
    if (collection)
      return saveCustomerVisit(
        {
          customer: c.name,
          visit_time: erpTime(s.at),
          employee: employeeDetails?.name,
          user: employeeDetails?.user_id,
          sent_to: 'Collection visits',
          latitude: s.fix.lat,
          longitude: s.fix.lng,
          accuracy: s.fix.accuracy ?? undefined,
          altitude: s.fix.altitude ?? undefined,
          heading: s.heading ?? undefined,
          address: s.address || undefined,
          map_link: `https://maps.google.com/?q=${s.fix.lat},${s.fix.lng}`,
          note: note.trim() || undefined,
        },
        s.base64,
        visitFileName(c.customer_name || c.name, s.at).replace(/^Visit-/, 'Collection-'),
        'Collection Visit Image',
      );
    return saveCustomerVisit(
      {
        ...(c.isNew
          ? {new_customer: 1, customer_name: c.customer_name, customer_phone: c.phone || undefined}
          : {customer: c.name}),
        visit_time: erpTime(s.at),
        employee: employeeDetails?.name,
        sales_person: salesPerson || undefined,
        user: employeeDetails?.user_id,
        manager_user: mgr.user,
        latitude: s.fix.lat,
        longitude: s.fix.lng,
        accuracy: s.fix.accuracy ?? undefined,
        altitude: s.fix.altitude ?? undefined,
        heading: s.heading ?? undefined,
        address: s.address || undefined,
        map_link: `https://maps.google.com/?q=${s.fix.lat},${s.fix.lng}`,
        note: note.trim() || undefined,
      },
      s.base64,
      visitFileName(c.customer_name || c.name, s.at),
    );
  }

  async function send(skipErp = false) {
    if (!shot || !customer) return;
    if (!manager) {
      Alert.alert(TITLE, 'No BDM is set for you in ERP (Employee > Reports To). Ask HR to set it.');
      return;
    }
    if (!messenger) {
      Alert.alert(TITLE, 'Sign in to Durar Messenger first, then send again.', [
        {text: 'Cancel', style: 'cancel'},
        {text: 'Open Messenger', onPress: () => navigation.navigate('Messenger')},
      ]);
      return;
    }
    setStage('sending');
    let entry = '';
    if (!skipErp) {
      try {
        entry = await saveInErp(shot, customer, manager);
      } catch (error: any) {
        setStage('review');
        const why = error?.response?.data?._server_messages || error?.message || '';
        Alert.alert(
          'Not saved in ERP',
          `The visit could not be saved in ERP. ${String(why).slice(0, 160)}`,
          [
            {text: 'Try again', onPress: () => send(false)},
            {text: collection ? 'Send to the groups only' : 'Send to BDM only', onPress: () => send(true)},
            {text: 'Cancel', style: 'cancel'},
          ],
        );
        return;
      }
    }
    if (collection) {
      try {
        const body = collectionCaption({
          customer: customer.customer_name || customer.name,
          collector: employeeDetails?.employee_name,
          at: shot.at,
          address: shot.address,
          fix: shot.fix,
          note,
          entry,
        });
        const {sentTo} = await sendCollectionVisit(
          {
            uri: shot.uri,
            name: visitFileName(customer.customer_name || customer.name, shot.at).replace(/^Visit-/, 'Collection-'),
            mime: 'image/jpeg',
            size: shot.size,
            compressed: true,
          },
          {
            clientId: `cv${shot.at.getTime()}`,
            body,
            location: {
              lat: Math.round(shot.fix.lat * 1e6) / 1e6,
              lng: Math.round(shot.fix.lng * 1e6) / 1e6,
              ...(shot.fix.accuracy != null ? {accuracy: Math.round(shot.fix.accuracy)} : {}),
              ...(shot.address ? {address: shot.address.slice(0, 300)} : {}),
            },
          },
        );
        Alert.alert('Sent', `Your visit to ${customer.customer_name || customer.name} was sent to ${sentTo.join(' and ')}.${entry ? `\nSaved in ERP as ${entry}.` : ''}`);
        setShot(null);
        setCustomer(null);
        setNote('');
        setStage('camera');
      } catch (error: any) {
        setStage('review');
        Alert.alert('Not sent', `${error?.message || 'Durar Messenger could not be reached.'}${entry ? `\nThe visit is saved in ERP as ${entry}.` : ''}`);
      }
      return;
    }
    try {
      const conversationId = await messenger.openDirect(manager.user);
      const caption = visitCaption({
        customer: customer.customer_name || customer.name,
        newCustomer: customer.isNew,
        phone: customer.phone,
        salesman: employeeDetails?.employee_name,
        at: shot.at,
        address: shot.address,
        fix: shot.fix,
        note,
      });
      await messenger.sendFile(
        conversationId,
        {
          uri: shot.uri,
          name: visitFileName(customer.customer_name || customer.name, shot.at),
          mime: 'image/jpeg',
          size: shot.size,
          compressed: true,
        },
        false,
        null,
        caption + (entry ? `\nERP: ${entry}` : ''),
      );
      messenger.sendLocation(conversationId, {
        lat: Math.round(shot.fix.lat * 1e6) / 1e6,
        lng: Math.round(shot.fix.lng * 1e6) / 1e6,
        ...(shot.fix.accuracy != null ? {accuracy: Math.round(shot.fix.accuracy)} : {}),
        ...(shot.address ? {address: shot.address.slice(0, 300)} : {}),
      });
      Alert.alert('Sent', `Your visit to ${customer.customer_name || customer.name} was sent to your BDM.${entry ? `\nSaved in ERP as ${entry}.` : ''}`);
      setShot(null);
      setCustomer(null);
      setNote('');
      setStage('camera');
    } catch (error: any) {
      setStage('review');
      Alert.alert(
        'Not sent',
        `${error?.message || 'Durar Messenger could not be reached.'}${entry ? `\nThe visit is saved in ERP as ${entry}.` : ''}`,
      );
    }
  }

  // ---- Camera ----
  if (!permission) return <View style={styles.black} />;
  if (!permission.granted)
    return (
      <View style={styles.center}>
        <Text style={styles.info}>The camera is needed to take {collection ? 'collection' : 'customer'} visit photos.</Text>
        <Pressable style={styles.primary} onPress={requestPermission} testID="visit-allow-camera">
          <Text style={styles.primaryText}>Allow camera</Text>
        </Pressable>
      </View>
    );

  if ((stage === 'review' || stage === 'sending') && shot)
    return (
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.review} keyboardShouldPersistTaps="handled">
          <Image source={{uri: shot.uri}} style={styles.photo} resizeMode="contain" />
          <Text style={styles.label}>Customer</Text>
          <Pressable style={styles.field} onPress={() => setPicking(true)} disabled={stage === 'sending'}>
            <Text style={customer ? styles.fieldText : styles.placeholder} numberOfLines={2}>
              {customer ? customer.customer_name || customer.name : 'Select customer'}
            </Text>
            {customer?.isNew ? (
              <Text style={styles.newTag}>New customer{customer.phone ? ` · ${customer.phone}` : ''}</Text>
            ) : null}
          </Pressable>
          <Text style={styles.label}>Note (optional)</Text>
          <TextInput
            style={[styles.field, styles.note]}
            value={note}
            onChangeText={setNote}
            placeholder="What was the visit about?"
            placeholderTextColor="#999"
            multiline
            maxLength={500}
            editable={stage !== 'sending'}
          />
          <Text style={styles.to}>
            {collection
              ? 'Will be sent to the collection group'
              : manager === undefined
              ? 'Finding your BDM…'
              : manager
                ? 'Will be sent to BDM'
                : 'No BDM set in ERP (Employee > Reports To)'}
          </Text>
          <View style={styles.row}>
            <Pressable style={[styles.secondary, styles.flex]} onPress={retake} disabled={stage === 'sending'}>
              <Text style={styles.secondaryText}>Retake</Text>
            </Pressable>
            <Pressable
              style={[styles.primary, styles.flex, (!customer || !manager || stage === 'sending') && styles.disabled]}
              onPress={() => send(false)}
              disabled={!customer || !manager || stage === 'sending'}>
              {stage === 'sending' ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryText}>Send</Text>
              )}
            </Pressable>
          </View>
        </ScrollView>
        <CustomerPicker
          visible={picking}
          salesPerson={salesPerson}
          customers={customers}
          allowNew={!collection}
          onClose={() => setPicking(false)}
          onPick={c => {
            setCustomer(c);
            setPicking(false);
          }}
        />
      </KeyboardAvoidingView>
    );

  return (
    <View style={styles.black}>
      {focused && (stage === 'camera' || stage === 'stamping') ? (
        <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" />
      ) : null}
      {/* The faded map, top left. */}
      <View style={styles.map} pointerEvents="none">
        {tiles.map((t, i) => (
          <Image
            key={i}
            source={{uri: t.src}}
            style={[styles.tile, {left: t.left, top: t.top}]}
          />
        ))}
        <View style={styles.dotHalo} />
        <View style={styles.dot} />
        <Text style={styles.osm}>© OpenStreetMap</Text>
      </View>
      {/* The stamp lines, top right. */}
      <View style={styles.lines} pointerEvents="none">
        {fix ? (
          lines.map((l, i) => (
            <Text key={i} style={styles.line} numberOfLines={2}>
              {l}
            </Text>
          ))
        ) : (
          <Text style={styles.line}>{locError || 'Finding your location…'}</Text>
        )}
      </View>
      <Compass heading={heading} />
      <View style={styles.shutterBar}>
        <Pressable
          accessibilityLabel="Take photo"
          testID="visit-shutter"
          style={[styles.shutter, (!fix || stage !== 'camera') && styles.disabled]}
          onPress={takePhoto}
          disabled={stage !== 'camera'}>
          {stage === 'stamping' ? <ActivityIndicator color={BRAND_BLUE} /> : <View style={styles.shutterInner} />}
        </Pressable>
      </View>
      {stage === 'stamping' ? (
        <WebView
          ref={web}
          originWhitelist={['*']}
          source={{html: STAMP_HTML}}
          onMessage={e => fromStamper(e.nativeEvent.data)}
          style={styles.hiddenWeb}
          javaScriptEnabled
        />
      ) : null}
    </View>
  );
}

function Compass({heading}: {heading: number | null}) {
  const rot = heading == null ? 0 : -heading;
  return (
    <View style={styles.compass} pointerEvents="none">
      <Svg width={92} height={92} viewBox="-50 -50 100 100">
        <Circle r={48} fill="rgba(0,0,0,0.35)" />
        <Circle r={44} stroke="rgba(255,255,255,0.85)" strokeWidth={2.5} fill="none" />
        <G rotation={rot}>
          {(['N', 'E', 'S', 'W'] as const).map((d, i) => {
            const a = (i * 90 * Math.PI) / 180;
            return (
              <SvgText
                key={d}
                x={Math.sin(a) * 32}
                y={-Math.cos(a) * 32 + 4.5}
                rotation={i * 90}
                origin={`${Math.sin(a) * 32}, ${-Math.cos(a) * 32}`}
                fill="#fff"
                fontSize={13}
                fontWeight="700"
                textAnchor="middle">
                {d}
              </SvgText>
            );
          })}
          <Path d="M0,-24 L6,0 L-6,0 Z" fill="#29b6f6" />
          <Path d="M0,24 L6,0 L-6,0 Z" fill="rgba(255,255,255,0.8)" />
        </G>
      </Svg>
    </View>
  );
}

function CustomerPicker({
  visible,
  salesPerson,
  customers,
  allowNew = true,
  onClose,
  onPick,
}: {
  visible: boolean;
  allowNew?: boolean;
  salesPerson: string | null | undefined;
  customers: Customer[];
  onClose: () => void;
  onPick: (c: Customer) => void;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(false);
  // The "New customer (not in my list)" form instead of the list.
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const own = !!salesPerson;
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible) setAdding(false);
  }, [visible]);

  function startAdding() {
    setNewName(query.trim());
    setNewPhone('');
    setAdding(true);
  }

  const nameOk = newName.trim().length >= 2;
  function useNew() {
    if (!nameOk) return;
    onPick({name: '', customer_name: newName.trim().slice(0, 140), isNew: true, phone: newPhone.trim().slice(0, 30)});
  }

  // Staff without a Sales Person record search all customers.
  useEffect(() => {
    if (own || !visible) return;
    const q = query.trim();
    if (q.length < 2) {
      setFound([]);
      return;
    }
    setLoading(true);
    const id = setTimeout(() => {
      getVisitCustomers({search: q})
        .then(setFound, () => setFound([]))
        .finally(() => setLoading(false));
    }, 350);
    return () => clearTimeout(id);
  }, [own, visible, query]);

  const list = useMemo(() => {
    if (!own) return found;
    const q = query.trim().toLowerCase();
    return q
      ? customers.filter(c => (c.customer_name || c.name).toLowerCase().includes(q))
      : customers;
  }, [own, found, customers, query]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.pickerScreen, {paddingTop: insets.top + 12, paddingBottom: insets.bottom}]}>
        <View style={styles.pickerTop}>
          <Text style={styles.pickerTitle}>{adding ? 'New customer' : own ? 'Your customers' : 'Find customer'}</Text>
          <Pressable onPress={adding ? () => setAdding(false) : onClose} hitSlop={10}>
            <Text style={styles.close}>{adding ? 'Back' : 'Close'}</Text>
          </Pressable>
        </View>
        {adding ? (
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <ScrollView contentContainerStyle={styles.newForm} keyboardShouldPersistTaps="handled">
              <Text style={styles.newHelp}>For a customer who is not in your list. Your BDM sees it is a new customer.</Text>
              <Text style={styles.label}>Customer name</Text>
              <TextInput
                style={[styles.field, styles.fieldText]}
                value={newName}
                onChangeText={setNewName}
                placeholder="Company or shop name"
                placeholderTextColor="#999"
                maxLength={140}
                autoFocus
              />
              <Text style={styles.label}>Phone (optional)</Text>
              <TextInput
                style={[styles.field, styles.fieldText]}
                value={newPhone}
                onChangeText={setNewPhone}
                placeholder="05xxxxxxxx"
                placeholderTextColor="#999"
                keyboardType="phone-pad"
                maxLength={30}
              />
              <Pressable style={[styles.primary, styles.newUse, !nameOk && styles.disabled]} onPress={useNew} disabled={!nameOk}>
                <Text style={styles.primaryText}>Use this customer</Text>
              </Pressable>
            </ScrollView>
          </KeyboardAvoidingView>
        ) : (
          <>
          <TextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder={own ? 'Search your customers' : 'Type at least 2 letters'}
            placeholderTextColor="#999"
            autoFocus
          />
          {loading || salesPerson === undefined ? <ActivityIndicator style={styles.pad} color={BRAND_BLUE} /> : null}
          <FlatList
            data={list}
            keyExtractor={c => c.name}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={30}
            renderItem={({item}) => (
              <Pressable style={styles.customer} onPress={() => onPick(item)}>
                <Text style={styles.customerText}>{item.customer_name || item.name}</Text>
              </Pressable>
            )}
            ListEmptyComponent={
              !loading && salesPerson !== undefined ? (
                <Text style={styles.empty}>
                  {own ? 'No customers found.' : query.trim().length < 2 ? 'Search by customer name.' : 'No customers found.'}
                </Text>
              ) : null
            }
            ListFooterComponent={
              salesPerson !== undefined && allowNew ? (
                <Pressable style={styles.newRow} onPress={startAdding}>
                  <Text style={styles.newRowText}>+ New customer (not in my list)</Text>
                </Pressable>
              ) : null
            }
          />
          </>
        )}
      </View>
    </Modal>
  );
}

const shadow = {textShadowColor: 'rgba(0,0,0,0.9)', textShadowOffset: {width: 1, height: 1}, textShadowRadius: 3};
const styles = StyleSheet.create({
  flex: {flex: 1},
  black: {flex: 1, backgroundColor: '#000'},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#fff'},
  info: {fontSize: 16, color: '#333', textAlign: 'center', marginBottom: 16},
  map: {
    position: 'absolute',
    top: 10,
    left: 10,
    width: PREVIEW_MAP,
    height: PREVIEW_MAP,
    overflow: 'hidden',
    opacity: 0.45,
    backgroundColor: '#e8e8e8',
  },
  dotHalo: {
    position: 'absolute',
    left: PREVIEW_MAP / 2 - 12,
    top: PREVIEW_MAP / 2 - 12,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: 'rgba(66,133,244,0.3)',
  },
  dot: {
    position: 'absolute',
    left: PREVIEW_MAP / 2 - 6,
    top: PREVIEW_MAP / 2 - 6,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#4285f4',
    borderWidth: 2,
    borderColor: '#fff',
  },
  tile: {position: 'absolute', width: 256, height: 256},
  osm: {position: 'absolute', left: 3, bottom: 1, fontSize: 7, color: 'rgba(0,0,0,0.7)'},
  lines: {position: 'absolute', top: 10, right: 10, left: PREVIEW_MAP + 20, alignItems: 'flex-end'},
  line: {color: '#fff', fontSize: 13, fontWeight: '600', textAlign: 'right', ...shadow},
  compass: {position: 'absolute', left: 12, bottom: 24},
  shutterBar: {position: 'absolute', bottom: 24, left: 0, right: 0, alignItems: 'center'},
  shutter: {
    width: 76,
    height: 76,
    borderRadius: 38,
    borderWidth: 4,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.25)',
  },
  shutterInner: {width: 58, height: 58, borderRadius: 29, backgroundColor: '#fff'},
  disabled: {opacity: 0.5},
  hiddenWeb: {position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, top: 0},
  review: {padding: 16, backgroundColor: '#fff', flexGrow: 1},
  photo: {width: '100%', aspectRatio: 3 / 4, backgroundColor: '#000', borderRadius: 8},
  label: {marginTop: 16, marginBottom: 6, fontSize: 14, fontWeight: '600', color: '#333'},
  field: {borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 12, minHeight: 46, justifyContent: 'center'},
  fieldText: {fontSize: 16, color: '#111'},
  placeholder: {fontSize: 16, color: '#999'},
  note: {minHeight: 70, textAlignVertical: 'top', fontSize: 15, color: '#111'},
  to: {marginTop: 14, fontSize: 13, color: '#555'},
  row: {flexDirection: 'row', gap: 12, marginTop: 16, marginBottom: 24},
  primary: {
    backgroundColor: BRAND_BLUE,
    borderRadius: 8,
    paddingVertical: 14,
    paddingHorizontal: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryText: {color: '#fff', fontSize: 16, fontWeight: '700'},
  secondary: {borderWidth: 1, borderColor: BRAND_BLUE, borderRadius: 8, paddingVertical: 14, alignItems: 'center'},
  secondaryText: {color: BRAND_BLUE, fontSize: 16, fontWeight: '700'},
  pickerScreen: {flex: 1, backgroundColor: '#fff'},
  pickerTop: {flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16},
  pickerTitle: {fontSize: 18, fontWeight: '700', color: '#111'},
  close: {fontSize: 16, color: BRAND_BLUE, fontWeight: '600', paddingVertical: 6, paddingLeft: 12},
  search: {margin: 16, borderWidth: 1, borderColor: '#ccc', borderRadius: 8, padding: 12, fontSize: 16, color: '#111'},
  pad: {margin: 12},
  customer: {paddingVertical: 14, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#ddd'},
  customerText: {fontSize: 16, color: '#111'},
  empty: {textAlign: 'center', color: '#777', marginTop: 24},
  newTag: {marginTop: 4, fontSize: 13, color: BRAND_BLUE, fontWeight: '600'},
  newRow: {paddingVertical: 16, paddingHorizontal: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#ddd'},
  newRowText: {fontSize: 16, color: BRAND_BLUE, fontWeight: '700'},
  newForm: {paddingHorizontal: 16, paddingBottom: 24},
  newHelp: {marginTop: 12, fontSize: 14, color: '#555'},
  newUse: {marginTop: 20},
});
