import React, { useEffect, useState, useCallback } from 'react';
import { View, Text, TextInput, TouchableOpacity, ScrollView, StyleSheet, Platform, Alert, SafeAreaView, Modal } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import MapView, { Marker } from 'react-native-maps';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';

const GEO_TASK = 'magaza-yakinlik';
const KEY = 'plan-verisi-v1';

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowAlert: true, shouldPlaySound: true, shouldSetBadge: false }),
});

// Mağaza bölgesine girince çalışır (uygulama kapalıyken de)
TaskManager.defineTask(GEO_TASK, async ({ data, error }) => {
  if (error || data?.eventType !== Location.GeofencingEventType.Enter) return;
  const raw = await AsyncStorage.getItem(KEY);
  const { items = [], stores = [] } = raw ? JSON.parse(raw) : {};
  const store = stores.find((s) => s.id === data.region.identifier);
  if (!store) return;
  const todo = items.filter((i) => i.storeId === store.id && !i.done).map((i) => i.text);
  if (!todo.length) return;
  await Notifications.scheduleNotificationAsync({
    content: { title: `${store.name} yakınındasın`, body: `Alınacaklar: ${todo.join(', ')}` },
    trigger: null,
  });
});

const dayKey = (d) => new Date(d).toISOString().slice(0, 10);
const today = () => dayKey(new Date(Date.now() - new Date().getTimezoneOffset() * 60000));
const localKey = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const at = (dateStr, h) => { const d = new Date(dateStr + 'T00:00:00'); d.setHours(h, 0, 0, 0); return d; };

async function scheduleTask(task) {
  const ids = [];
  const plans = [
    [new Date(at(task.due, 9).getTime() - 86400000), `Yarın son gün: ${task.title}`],
    [at(task.due, 8), `Bugün son gün: ${task.title}`],
  ];
  for (const [date, body] of plans) {
    if (date > new Date()) {
      ids.push(await Notifications.scheduleNotificationAsync({
        content: { title: 'Görev hatırlatma', body },
        trigger: { type: 'date', date, channelId: 'gorevler' },
      }));
    }
  }
  return ids;
}

export default function App() {
  const [tab, setTab] = useState('bugun');
  const [data, setData] = useState({ tasks: [], items: [], stores: [] });
  const [loaded, setLoaded] = useState(false);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(today());
  const [itemText, setItemText] = useState('');
  const [storeName, setStoreName] = useState('');
  const [pickStore, setPickStore] = useState(null);
  const [showDate, setShowDate] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [pin, setPin] = useState(null);
  const [region, setRegion] = useState({ latitude: 39.0, longitude: 35.0, latitudeDelta: 12, longitudeDelta: 12 });

  useEffect(() => {
    (async () => {
      const raw = await AsyncStorage.getItem(KEY);
      if (raw) setData(JSON.parse(raw));
      if (Platform.OS === 'android') {
        await Notifications.setNotificationChannelAsync('gorevler', { name: 'Görevler', importance: Notifications.AndroidImportance.HIGH });
      }
      await Notifications.requestPermissionsAsync();
      setLoaded(true);
    })();
  }, []);

  const save = useCallback(async (next) => {
    setData(next);
    await AsyncStorage.setItem(KEY, JSON.stringify(next));
    // Geofence'leri güncelle (Android sınırı ~100 bölge)
    const active = next.stores.filter((s) => next.items.some((i) => i.storeId === s.id && !i.done));
    try {
      if (await TaskManager.isTaskRegisteredAsync(GEO_TASK)) await Location.stopGeofencingAsync(GEO_TASK);
      if (active.length) {
        await Location.startGeofencingAsync(GEO_TASK, active.map((s) => ({
          identifier: s.id, latitude: s.lat, longitude: s.lng, radius: 200, notifyOnEnter: true, notifyOnExit: false,
        })));
      }
    } catch (e) { console.warn(e); }
  }, []);

  const askPermissions = async () => {
    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== 'granted') { Alert.alert('Konum izni gerekli'); return false; }
    const bg = await Location.requestBackgroundPermissionsAsync();
    if (bg.status !== 'granted') Alert.alert('Uyarı', 'Uygulama kapalıyken uyarı için konum iznini "Her zaman izin ver" yapın.');
    return true;
  };

  const saveStore = (lat, lng) => {
    const st = { id: String(Date.now()), name: storeName.trim(), lat, lng };
    setStoreName(''); setPin(null); setMapOpen(false);
    save({ ...data, stores: [...data.stores, st] });
  };

  const addStoreHere = async () => {
    if (!storeName.trim()) return Alert.alert('Önce mağaza adını yazın');
    if (!(await askPermissions())) return;
    const pos = await Location.getCurrentPositionAsync({});
    saveStore(pos.coords.latitude, pos.coords.longitude);
  };

  const openMap = async () => {
    if (!storeName.trim()) return Alert.alert('Önce mağaza adını yazın');
    if (!(await askPermissions())) return;
    try {
      const pos = await Location.getCurrentPositionAsync({});
      setRegion({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, latitudeDelta: 0.01, longitudeDelta: 0.01 });
    } catch (e) {}
    setPin(null);
    setMapOpen(true);
  };

  const addItem = () => {
    if (!itemText.trim()) return;
    save({ ...data, items: [...data.items, { id: String(Date.now()), text: itemText.trim(), storeId: pickStore, done: false }] });
    setItemText('');
  };

  const addTask = async () => {
    if (!title.trim()) return Alert.alert('Görev başlığını yazın');
    const t = { id: String(Date.now()), title: title.trim(), due, done: false };
    t.notifIds = await scheduleTask(t);
    setTitle('');
    save({ ...data, tasks: [...data.tasks, t] });
  };

  const toggleTask = async (t) => {
    if (!t.done) for (const id of t.notifIds || []) await Notifications.cancelScheduledNotificationAsync(id);
    save({ ...data, tasks: data.tasks.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)) });
  };
  const toggleItem = (i) => save({ ...data, items: data.items.map((x) => (x.id === i.id ? { ...x, done: !x.done } : x)) });

  if (!loaded) return null;
  const td = today();
  const tomorrow = dayKey(new Date(Date.now() + 86400000 - new Date().getTimezoneOffset() * 60000));
  const open = data.tasks.filter((t) => !t.done).sort((a, b) => a.due.localeCompare(b.due));
  const storeOf = (id) => data.stores.find((s) => s.id === id)?.name;

  const Row = ({ done, label, sub, onPress, warn }) => (
    <TouchableOpacity style={s.row} onPress={onPress}>
      <Text style={s.check}>{done ? '☑' : '☐'}</Text>
      <View style={{ flex: 1 }}>
        <Text style={[s.rowText, done && s.done]}>{label}</Text>
        {!!sub && <Text style={[s.sub, warn && { color: '#b3261e' }]}>{sub}</Text>}
      </View>
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={s.screen}>
      <View style={s.tabs}>
        {[['bugun', 'Bugün'], ['gorev', 'Görevler'], ['alisveris', 'Alışveriş']].map(([k, l]) => (
          <TouchableOpacity key={k} style={[s.tab, tab === k && s.tabOn]} onPress={() => setTab(k)}>
            <Text style={[s.tabText, tab === k && { color: '#fff' }]}>{l}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        {tab === 'bugun' && (
          <>
            <Text style={s.h}>Bugünün planı</Text>
            {open.filter((t) => t.due <= tomorrow).length === 0 && <Text style={s.sub}>Bugün ve yarın için görev yok.</Text>}
            {open.filter((t) => t.due <= tomorrow).map((t) => (
              <Row key={t.id} label={t.title} onPress={() => toggleTask(t)}
                sub={t.due < td ? 'Gecikti: ' + t.due : t.due === td ? 'Bugün son gün' : 'Yarın son gün'} warn={t.due <= td} />
            ))}
            <Text style={[s.h, { marginTop: 24 }]}>Alınacaklar</Text>
            {data.items.filter((i) => !i.done).map((i) => (
              <Row key={i.id} label={i.text} sub={storeOf(i.storeId) || 'Mağaza seçilmedi'} onPress={() => toggleItem(i)} />
            ))}
          </>
        )}
        {tab === 'gorev' && (
          <>
            <TextInput style={s.input} placeholder="Yapılacak iş" value={title} onChangeText={setTitle} />
            <TouchableOpacity style={s.input} onPress={() => setShowDate(true)}>
              <Text>Son tarih: {new Date(due + 'T00:00:00').toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', weekday: 'long' })}</Text>
            </TouchableOpacity>
            {showDate && (
              <DateTimePicker value={new Date(due + 'T00:00:00')} mode="date" minimumDate={new Date()}
                onChange={(e, d) => { setShowDate(false); if (e.type === 'set' && d) setDue(localKey(d)); }} />
            )}
            <TouchableOpacity style={s.btn} onPress={addTask}><Text style={s.btnText}>Görev ekle</Text></TouchableOpacity>
            <Text style={s.sub}>Son günden 1 gün önce 09:00 ve son gün 08:00'de uyarılırsın.</Text>
            {data.tasks.map((t) => <Row key={t.id} done={t.done} label={t.title} sub={t.due} onPress={() => toggleTask(t)} />)}
          </>
        )}
        {tab === 'alisveris' && (
          <>
            <Text style={s.h}>Mağaza ekle</Text>
            <TextInput style={s.input} placeholder="Mağaza adı (örn. Migros)" value={storeName} onChangeText={setStoreName} />
            <TouchableOpacity style={s.btn} onPress={openMap}><Text style={s.btnText}>Haritadan seç</Text></TouchableOpacity>
            <TouchableOpacity style={s.btn2} onPress={addStoreHere}><Text style={s.btn2Text}>Şu anki konumumu kaydet</Text></TouchableOpacity>
            <Text style={[s.h, { marginTop: 24 }]}>Malzeme ekle</Text>
            <TextInput style={s.input} placeholder="Malzeme" value={itemText} onChangeText={setItemText} />
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {data.stores.map((st) => (
                <TouchableOpacity key={st.id} style={[s.chip, pickStore === st.id && s.chipOn]} onPress={() => setPickStore(st.id)}>
                  <Text style={pickStore === st.id && { color: '#fff' }}>{st.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <TouchableOpacity style={s.btn} onPress={addItem}><Text style={s.btnText}>Listeye ekle</Text></TouchableOpacity>
            {data.items.map((i) => <Row key={i.id} done={i.done} label={i.text} sub={storeOf(i.storeId)} onPress={() => toggleItem(i)} />)}
          </>
        )}
      </ScrollView>
      <Modal visible={mapOpen} animationType="slide" onRequestClose={() => setMapOpen(false)}>
        <View style={{ flex: 1 }}>
          <MapView style={{ flex: 1 }} initialRegion={region} showsUserLocation onPress={(e) => setPin(e.nativeEvent.coordinate)}>
            {pin && <Marker coordinate={pin} title={storeName} />}
          </MapView>
          <View style={s.mapBar}>
            <Text style={s.sub}>{pin ? `${storeName} için konum seçildi` : 'Mağazanın yerine dokun'}</Text>
            <TouchableOpacity style={[s.btn, !pin && { opacity: 0.4 }]} disabled={!pin} onPress={() => saveStore(pin.latitude, pin.longitude)}>
              <Text style={s.btnText}>Bu konumu kaydet</Text>
            </TouchableOpacity>
            <TouchableOpacity style={s.btn2} onPress={() => setMapOpen(false)}><Text style={s.btn2Text}>Vazgeç</Text></TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#f6f7f4', paddingTop: Platform.OS === 'android' ? 32 : 0 },
  tabs: { flexDirection: 'row', margin: 12, backgroundColor: '#e3e7de', borderRadius: 12, padding: 4 },
  tab: { flex: 1, padding: 10, alignItems: 'center', borderRadius: 9 },
  tabOn: { backgroundColor: '#2f5d50' },
  tabText: { fontWeight: '600', color: '#2f3b36' },
  h: { fontSize: 20, fontWeight: '700', marginBottom: 8, color: '#1d2a25' },
  input: { backgroundColor: '#fff', borderRadius: 10, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: '#d5dbd0' },
  btn: { backgroundColor: '#2f5d50', padding: 14, borderRadius: 10, alignItems: 'center', marginVertical: 8 },
  btnText: { color: '#fff', fontWeight: '700' },
  btn2: { padding: 14, borderRadius: 10, alignItems: 'center', borderWidth: 1, borderColor: '#2f5d50', marginBottom: 8 },
  btn2Text: { color: '#2f5d50', fontWeight: '700' },
  mapBar: { padding: 16, backgroundColor: '#f6f7f4' },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: 1, borderColor: '#e3e7de' },
  check: { fontSize: 22, marginRight: 12 },
  rowText: { fontSize: 16, color: '#1d2a25' },
  done: { textDecorationLine: 'line-through', color: '#8a948f' },
  sub: { color: '#5d6b64', fontSize: 13, marginVertical: 2 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: '#e3e7de', marginRight: 8 },
  chipOn: { backgroundColor: '#2f5d50' },
});
