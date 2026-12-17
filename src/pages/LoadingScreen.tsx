import { Logo, Spinner } from '../components/ui';

export default function LoadingScreen() {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-6 bg-surface">
      <Logo className="h-24" />
      <Spinner />
    </div>
  );
}
