import {
  Activity,
  ArrowRight,
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Cloud,
  Coins,
  Copy,
  Cpu,
  CreditCard,
  Database,
  DollarSign,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Globe,
  HardDrive,
  History,
  Inbox,
  Info,
  Keyboard,
  KeyRound,
  Laptop,
  LayoutDashboard,
  LifeBuoy,
  ListChecks,
  Lock,
  LogOut,
  Mail,
  Megaphone,
  Menu,
  Monitor,
  Pause,
  Play,
  Plus,
  Receipt,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Trash2,
  TriangleAlert,
  Upload,
  User,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode, SVGProps } from "react";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children" | "ref"> { size?: number | string; title?: string }
type IconComponent = (props: IconProps) => ReactNode;

/**
 * Functional icons are Lucide (brand ICONOGRAPHY), drawn at the UI kit's 15px / 1.7 stroke and
 * colored by the surrounding text role. Consumers import only these named wrappers from the package
 * root, so the icon vocabulary stays curated and Lucide never becomes a direct app dependency.
 */
function brandIcon(Glyph: LucideIcon): IconComponent {
  return function Icon({ size = 15, title, ...props }: IconProps) {
    return (
      <Glyph size={size} strokeWidth={1.7} role={title ? "img" : undefined} aria-hidden={title ? undefined : true} {...props}>
        {title ? <title>{title}</title> : null}
      </Glyph>
    );
  };
}

export const ActivityIcon = /*#__PURE__*/ brandIcon(Activity);
export const AlertTriangleIcon = /*#__PURE__*/ brandIcon(TriangleAlert);
export const ArrowRightIcon = /*#__PURE__*/ brandIcon(ArrowRight);
export const BellIcon = /*#__PURE__*/ brandIcon(Bell);
export const CheckIcon = /*#__PURE__*/ brandIcon(Check);
export const ChevronLeftIcon = /*#__PURE__*/ brandIcon(ChevronLeft);
export const ChevronRightIcon = /*#__PURE__*/ brandIcon(ChevronRight);
export const CircleAlertIcon = /*#__PURE__*/ brandIcon(CircleAlert);
export const ClockIcon = /*#__PURE__*/ brandIcon(Clock);
export const CloudIcon = /*#__PURE__*/ brandIcon(Cloud);
export const CoinsIcon = /*#__PURE__*/ brandIcon(Coins);
export const CopyIcon = /*#__PURE__*/ brandIcon(Copy);
export const CpuIcon = /*#__PURE__*/ brandIcon(Cpu);
export const CreditCardIcon = /*#__PURE__*/ brandIcon(CreditCard);
export const DatabaseIcon = /*#__PURE__*/ brandIcon(Database);
export const DollarSignIcon = /*#__PURE__*/ brandIcon(DollarSign);
export const DownloadIcon = /*#__PURE__*/ brandIcon(Download);
export const ExternalLinkIcon = /*#__PURE__*/ brandIcon(ExternalLink);
export const EyeIcon = /*#__PURE__*/ brandIcon(Eye);
export const EyeOffIcon = /*#__PURE__*/ brandIcon(EyeOff);
export const FileTextIcon = /*#__PURE__*/ brandIcon(FileText);
export const GlobeIcon = /*#__PURE__*/ brandIcon(Globe);
export const HardDriveIcon = /*#__PURE__*/ brandIcon(HardDrive);
export const HistoryIcon = /*#__PURE__*/ brandIcon(History);
export const InboxIcon = /*#__PURE__*/ brandIcon(Inbox);
export const InfoIcon = /*#__PURE__*/ brandIcon(Info);
export const KeyboardIcon = /*#__PURE__*/ brandIcon(Keyboard);
export const KeyRoundIcon = /*#__PURE__*/ brandIcon(KeyRound);
export const LaptopIcon = /*#__PURE__*/ brandIcon(Laptop);
export const LayoutDashboardIcon = /*#__PURE__*/ brandIcon(LayoutDashboard);
export const LifeBuoyIcon = /*#__PURE__*/ brandIcon(LifeBuoy);
export const ListChecksIcon = /*#__PURE__*/ brandIcon(ListChecks);
export const LockIcon = /*#__PURE__*/ brandIcon(Lock);
export const LogOutIcon = /*#__PURE__*/ brandIcon(LogOut);
export const MailIcon = /*#__PURE__*/ brandIcon(Mail);
export const MegaphoneIcon = /*#__PURE__*/ brandIcon(Megaphone);
export const MenuIcon = /*#__PURE__*/ brandIcon(Menu);
export const MonitorIcon = /*#__PURE__*/ brandIcon(Monitor);
export const PauseIcon = /*#__PURE__*/ brandIcon(Pause);
export const PlayIcon = /*#__PURE__*/ brandIcon(Play);
export const PlusIcon = /*#__PURE__*/ brandIcon(Plus);
export const ReceiptIcon = /*#__PURE__*/ brandIcon(Receipt);
export const RefreshCwIcon = /*#__PURE__*/ brandIcon(RefreshCw);
export const ScrollTextIcon = /*#__PURE__*/ brandIcon(ScrollText);
export const SearchIcon = /*#__PURE__*/ brandIcon(Search);
export const ServerIcon = /*#__PURE__*/ brandIcon(Server);
export const SettingsIcon = /*#__PURE__*/ brandIcon(Settings);
export const ShieldAlertIcon = /*#__PURE__*/ brandIcon(ShieldAlert);
export const ShieldCheckIcon = /*#__PURE__*/ brandIcon(ShieldCheck);
export const ShieldIcon = /*#__PURE__*/ brandIcon(Shield);
export const SlidersHorizontalIcon = /*#__PURE__*/ brandIcon(SlidersHorizontal);
export const SmartphoneIcon = /*#__PURE__*/ brandIcon(Smartphone);
export const TerminalIcon = /*#__PURE__*/ brandIcon(Terminal);
export const Trash2Icon = /*#__PURE__*/ brandIcon(Trash2);
export const UploadIcon = /*#__PURE__*/ brandIcon(Upload);
export const UserIcon = /*#__PURE__*/ brandIcon(User);
export const UsersIcon = /*#__PURE__*/ brandIcon(Users);
export const XIcon = /*#__PURE__*/ brandIcon(X);
