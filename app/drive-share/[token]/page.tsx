import { DriveSharePage } from "@/components/drive/drive-share-page";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Flowplan Drive",
  robots: { index: false, follow: false },
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <DriveSharePage token={token} />;
}
