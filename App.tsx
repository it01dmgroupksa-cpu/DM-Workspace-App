import React, { useContext, useEffect, useState, useMemo } from 'react';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { NavigationContainer } from '@react-navigation/native';
import { createStackNavigator } from '@react-navigation/stack';
import {
  AttendanceIcon,
  SalesRFQIcon,
  RFQIcon,
  TaskManagementIcon,
  DirectoryIcon,
  LeaveIcon,
  ItemStockIcon,
  OutstandingSalesIcon,
  RequestFormIcon,
  AnnouncementIcon,
  UserIcon,
  TripIcon,
  WebviewIcon,
  DashboardIcon,
  VisitPhotoIcon
} from './src/components/icons';
import AttendanceManagement from './src/components/AttendanceManagement';
import LeaveManagement from './src/components/LeaveManagement';
import RFQ from './src/components/RequestForQuotation';
import SalesPersonRFQ from './src/components/SalesPersonRFQ';
import EmployeeDirectory from './src/components/EmployeeDirectory';
import SalesOutstanding from './src/components/SalesOutstandingReport';
import ItemsStock from './src/components/ItemsStock';
import AssignedTasks from './src/components/AssignedTasksView';
import TaskManagement from './src/components/TaskManagement';
import LoginScreen from './src/components/Login';
import DMOfficialMemo from './src/components/DMOfficialMemo';
import EmployeeProfile from './src/components/EmployeeProfile';
import MaterialsServiceRequestForm from './src/components/MaterialsServiceRequestForm';
import DeliveryTrip from './src/components/DeliveryTrip';
import DMWebView from './src/components/DMWebViewScreen';
import CEOCommandCentre from './src/components/CEOCommandCentreScreen';
import CustomerVisit, { CollectionVisitScreen } from './src/components/CustomerVisitScreen';
import { canSeeVisits } from './src/visits/visitStamp';
import { FLAG, useFlag } from './src/flags/flags';
import { getMyRoles, getSalesPersonOf } from './api';
import { EmployeeProvider, EmployeeContext } from './src/context/EmployeeContext';
import {
  markFirstScreen,
  MessengerRoot,
  MessengerScreen,
  messengerStart,
  navigationReady,
  navigationRef,
  startPlace,
  useChatSession,
  useUnread,
  watchPlace,
  type Place,
} from './src/messenger';
import { AppShell, BRAND_BLUE, MenuButton, type MenuItem } from './src/components/AppShell';
import MailScreen from './src/mail/MailScreen';
import { MailIcon } from './src/mail/MailIcon';
import { mailNavigationReady, useMailPush } from './src/mail/mailPush';

const Tab = createBottomTabNavigator();
const Stack = createStackNavigator();

interface Flags {
  showSales: boolean;
  showPurchaseRFQ: boolean;
  showChat: boolean;
  showDelivery: boolean;
  showCEO: boolean;
  showVisits: boolean;
  showCollectionVisits: boolean;
}

type Page = MenuItem & { component: React.ComponentType<any> };

const menuButton = () => <MenuButton />;
const noTabBar = () => null;

// Every page of the app, in sidebar order. Delivery, Sales and Purchase RFQ only for
// the staff ERP allows them (the Employee record's custom_* flags); the CEO Command Centre
// and Collection Visit Photo only for the people the panel's flags give them (src/flags).
function pagesFor(flags: Flags): Page[] {
  const pages: (Page | false)[] = [
    { name: 'Attendance', label: 'Attendance', Icon: AttendanceIcon, component: AttendanceManagement },
    { name: 'Directory', label: 'Directory', Icon: DirectoryIcon, component: EmployeeDirectory },
    flags.showDelivery && { name: 'Delivery', label: 'Delivery', Icon: TripIcon, component: DeliveryTrip, section: 'Work' },
    flags.showSales && { name: 'Sales RFQ', label: 'Sales RFQ', Icon: SalesRFQIcon, component: SalesPersonRFQ, section: 'Sales' },
    flags.showVisits && { name: 'CustomerVisit', label: 'Customer Visit Photo', Icon: VisitPhotoIcon, component: CustomerVisit, section: 'Sales' },
    flags.showCollectionVisits && { name: 'CollectionVisit', label: 'Collection Visit Photo', Icon: VisitPhotoIcon, component: CollectionVisitScreen, section: 'Work' },
    flags.showSales && { name: 'Items Stock', label: 'Items Stock', Icon: ItemStockIcon, component: ItemsStock, section: 'Sales' },
    flags.showSales && { name: 'Sales Outstanding', label: 'Sales Outstanding', Icon: OutstandingSalesIcon, component: SalesOutstanding, section: 'Sales' },
    flags.showPurchaseRFQ && { name: 'Purchase RFQ', label: 'Purchase RFQ', Icon: RFQIcon, component: RFQ, section: 'Purchase' },
    { name: 'Leave', label: 'Leave', Icon: LeaveIcon, component: LeaveManagement, section: 'My work' },
    { name: 'AssignedTasks', label: 'Assigned Tasks', Icon: TaskManagementIcon, component: AssignedTasks, section: 'My work' },
    { name: 'MaterialsServiceRequestForm', label: 'Request Form', Icon: RequestFormIcon, component: MaterialsServiceRequestForm, section: 'My work' },
    { name: 'DMOfficialMemo', label: 'Official Memo', Icon: AnnouncementIcon, component: DMOfficialMemo, section: 'Company' },
    { name: 'EmployeeProfile', label: 'Profile', Icon: UserIcon, component: EmployeeProfile, section: 'Company' },
    flags.showCEO && { name: 'CEOCommandCentre', label: 'CEO Command Centre', Icon: DashboardIcon, component: CEOCommandCentre, section: 'Company' },
    { name: 'DMWebView', label: 'Web View', Icon: WebviewIcon, component: DMWebView, section: 'Company' },
  ];
  return pages.filter(Boolean) as Page[];
}

// Durar Mail in the sidebar: not a page of the sidebar's own, but the Mail screen over the
// app (src/mail/MailScreen.tsx), like Messenger. Listed after Directory.
const MAIL_ITEM: MenuItem = { name: 'DurarMail', label: 'Durar Mail', Icon: MailIcon };
const withMail = (pages: MenuItem[]): MenuItem[] => {
  const at = pages.findIndex(p => p.name === 'Directory') + 1;
  return [...pages.slice(0, at), MAIL_ITEM, ...pages.slice(at)];
};

// The signed-in app: the sidebar (☰) instead of a bottom bar, and Chat as a round
// button bottom right. The pages are still a tab navigator with its bar hidden, so each
// keeps its state while you move between them. Exported for its test (who sees which page).
export const Home: React.FC<{ navigation: any }> = ({ navigation }) => {
  const { employeeDetails } = useContext(EmployeeContext);
  const unread = useUnread();
  const chatSession = useChatSession();
  const [active, setActive] = useState('Attendance');
  // Customer Visit Photo is for every salesman: the Salesman role or a Sales Person record
  // in ERP. Asked once per sign-in.
  const [roles, setRoles] = useState<string[] | null>(null);
  const [isSalesPerson, setIsSalesPerson] = useState(false);
  const userId = employeeDetails?.user_id;
  const employeeId = employeeDetails?.name;
  // The panel's flags for this person (Messenger's bootstrap, kept on the phone). This public
  // repository lists no staff: the panel decides who sees the staff-only pages.
  const ceoFlag = useFlag(FLAG.ceoCommandCentre, false, userId ?? null);
  const visitsFlag = useFlag(FLAG.customerVisits, false, userId ?? null);
  const collectionFlag = useFlag(FLAG.collectionVisits, false, userId ?? null);
  useEffect(() => {
    if (!userId) return;
    let live = true;
    getMyRoles(userId).then(r => live && setRoles(r), () => {});
    if (employeeId)
      getSalesPersonOf(employeeId).then(sp => live && setIsSalesPerson(!!sp), () => {});
    return () => {
      live = false;
    };
  }, [userId, employeeId]);

  const flags: Flags = {
    showSales: employeeDetails?.custom_allow_sales_rfq || false,
    showPurchaseRFQ: employeeDetails?.custom_allow_purchase_rfq || false,
    showChat: employeeDetails?.custom_allow_chat_module || false,
    showDelivery: employeeDetails?.custom_delivery_trip || false,
    showCEO: ceoFlag,
    showVisits: canSeeVisits(roles, isSalesPerson, visitsFlag),
    showCollectionVisits: collectionFlag,
  };
  const pages = useMemo(
    () => pagesFor(flags),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flags.showSales, flags.showPurchaseRFQ, flags.showDelivery, flags.showCEO, flags.showVisits, flags.showCollectionVisits],
  );
  const menu = useMemo(() => withMail(pages), [pages]);

  return (
    <AppShell
      items={menu}
      active={active}
      onSelect={name =>
        name === MAIL_ITEM.name ? navigation.navigate('Mail') : navigation.navigate('Home', { screen: name })
      }
      name={employeeDetails?.employee_name}
      subtitle={employeeDetails?.designation || employeeDetails?.department}
      chat={
        flags.showChat
          ? {
              unread: unread || 0,
              signedOut: chatSession.status === 'signedOut',
              onPress: () => navigation.navigate('Messenger'),
            }
          : null
      }>
      <Tab.Navigator
        tabBar={noTabBar}
        screenListeners={({ route }) => ({ focus: () => setActive(route.name) })}
        screenOptions={{
          headerShown: true,
          headerLeft: menuButton,
          headerStyle: { backgroundColor: BRAND_BLUE },
          headerTintColor: '#FFFFFF',
          headerTitleStyle: { fontWeight: '700' },
          headerTitleAlign: 'left',
        }}>
        {pages.map(p => (
          <Tab.Screen key={p.name} name={p.name} component={p.component} options={{ title: p.label }} />
        ))}
      </Tab.Navigator>
    </AppShell>
  );
};

const AppContent: React.FC = () => {
  const { employeeDetails } = useContext(EmployeeContext);
  // Where the app opens (src/messenger/entry.ts): the ERP sign-in, or straight into
  // Messenger when opened from a message notification or when the employee left the app
  // there a short while ago. Deciding takes a few milliseconds; showing nothing until
  // then means the sign-in page never flashes first.
  const [start, setStart] = useState<Place | null | undefined>(undefined);
  // A tapped mail notification opens Durar Mail at its message.
  useMailPush();
  useEffect(() => {
    let live = true;
    startPlace().then(place => live && setStart(place), () => live && setStart(null));
    const stop = watchPlace();
    return () => {
      live = false;
      stop();
    };
  }, []);
  if (start === undefined) return null;
  // No opening animation: the app goes straight in (the phone's own launch screen covers
  // the start). It used to hold every start for 3 seconds, calls included.
  return (
    <NavigationContainer
      ref={navigationRef}
      initialState={start && !employeeDetails ? messengerStart(start) : undefined}
      onReady={() => {
        // The start-up time the panel shows: the app's first screen is up (src/messenger/diagnostics.ts).
        markFirstScreen();
        navigationReady();
        mailNavigationReady();
      }}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {!employeeDetails ? (
          <>
            <Stack.Screen name="Login" component={LoginScreen} />
            {/* Messenger keeps its own 30-day sign-in, so it opens from here too. */}
            <Stack.Screen name="Messenger" component={MessengerScreen} />
            {/* Durar Mail keeps its own 30-day sign-in too (src/mail/mailAuth.ts). */}
            <Stack.Screen name="Mail" component={MailScreen} />
          </>
        ) : (
          <>
            <Stack.Screen name="Home" component={Home} />
            <Stack.Screen name="TaskManagement" component={TaskManagement} />
            <Stack.Screen name="Messenger" component={MessengerScreen} />
            <Stack.Screen name="Mail" component={MailScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
};

const App: React.FC = () => {
  return (
    <EmployeeProvider>
      <MessengerRoot>
        <AppContent />
      </MessengerRoot>
    </EmployeeProvider>
  );
};

export default App;
