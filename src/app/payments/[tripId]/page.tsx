// src/app/payments/[tripId]/page.tsx
import { notFound } from "next/navigation";
import { db } from "@/db";
import { payments } from "@/db/schema";
import { eq, and, isNull } from "drizzle-orm";
import { Preference } from "mercadopago";
import { client } from "@/app/lib/mercadoPago";
import { ReadCookieUserInformation } from "@/app/lib/auth";
import { getAppUrl } from "@/app/lib/app-url";
import MercadoPagoButton from "@/components/MercadoPagoButton";
import { TransactionStatus } from "@/types/transaction";
import TransactionDetailsCard from "@/components/TransactionDetailsCard";
import Link from "next/link";


interface PageProps {
    params: Promise<{ tripId: string }>;
}

export default async function TripPaymentPage({ params }: PageProps) {
    const { tripId } = await params;

    const internalUser = await ReadCookieUserInformation(`/payments/${tripId}`);
    if (!internalUser) throw new Error("Could not get the internal user");


    const payment = await db.query.payments.findFirst({
        where: and(
            eq(payments.trip_id, tripId),
            eq(payments.id_user, internalUser.id_user),
            isNull(payments.deleted_at)
        ),
    });

    if (!payment) {
        notFound();
    }

    // Pay via Mercado Pago if the payment is pending
    if (payment.status === "PENDING") {
        // Only the Mercado Pago call goes inside try/catch. The JSX is built afterwards,
        // because a try/catch around JSX doesn't catch rendering errors.
        let preferenceId: string | undefined;
        let preferenceFailed = false;

        try {
            const preference = new Preference(client);

            const baseUrl = getAppUrl();

            const result = await preference.create({
                body: {
                    notification_url: `${baseUrl}/api/webhook/mercadopago`, 
                    items: [
                        {
                            id: payment.trip_id,
                            title: `Viaje TowIt #${payment.trip_id}`,
                            quantity: 1,
                            unit_price: Number(payment.amount),
                            currency_id: "ARS",
                        }
                    ],
                    external_reference: payment.transaction_id,
                    back_urls: {
                        // Where the user lands after paying: back to this same page
                        success: `${baseUrl}/payments/${payment.trip_id}`,
                        failure: `${baseUrl}/payments/${payment.trip_id}`,
                        pending: `${baseUrl}/payments/${payment.trip_id}`,
                    },
                    auto_return: "approved",
                }
            });

            preferenceId = result.id;
        } catch (error) {
            console.error("Error creating the Mercado Pago preference:", error);
            preferenceFailed = true;
        }

        if (preferenceFailed) {
            return <div>Error al conectar con la pasarela de pagos.</div>;
        }

        if (!preferenceId) {
            return (
                <div className="min-h-screen flex items-center justify-center bg-slate-50">
                    <p className="text-xl text-slate-600 font-semibold">MercadoPago did not return a preference ID</p>
                </div>
            );
        }

        return (
            <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex items-center justify-center p-4">
                <div className="bg-white p-8 rounded-3xl shadow-sm border border-slate-200 max-w-md w-full text-center">
                    <h1 className="text-2xl font-extrabold text-slate-900 mb-2">Finalizar Pago</h1>
                    <p className="text-sm text-slate-500 mb-6">Viaje de auditoría correspondiente al identificador #{payment.trip_id}</p>
                    
                    <div className="bg-slate-50 rounded-2xl p-5 mb-8 flex justify-between items-center border border-slate-100">
                        <span className="text-slate-500 text-sm font-medium">Monto del servicio:</span>
                        <span className="text-2xl font-black text-slate-900">${payment.amount}</span>
                    </div>

                    {/* Embedded Mercado Pago button */}
                    <div className="w-full min-h-[48px]">
                        <MercadoPagoButton 
                            preferenceId={preferenceId} 
                            publicKey={process.env.MP_PUBLIC_KEY as string} 
                            />
                    </div>
                </div>
            </div>
        );
    }else {
        return (
            <div className="min-h-[calc(100vh-4rem)] bg-slate-50 flex flex-col items-center justify-center p-4 gap-6">
                
                <div className="text-center space-y-2 mt-4 sm:mt-0">
                    <h1 className="text-3xl font-extrabold text-slate-900 tracking-tight">
                        Resumen de Transacción
                    </h1>
                    <p className="text-slate-500 text-sm max-w-md mx-auto">
                        Aquí podés verificar el estado actual y los registros analíticos detallados del cobro correspondiente a este viaje.
                    </p>
                </div>

                <div className="w-full max-w-2xl">
                    <TransactionDetailsCard 
                        type="PAYMENT" 
                        {...payment} 
                        status={payment.status as TransactionStatus} 
                    />
                </div>

                <div className="w-full max-w-2xl mt-2 mb-8 flex flex-col gap-4">
                    
                    {/* Link to follow the trip in the customer app (hidden when CUSTOMER_SYSTEM_URL is not set) */}
                    {payment.status === "COMPLETED" && process.env.CUSTOMER_SYSTEM_URL && (
                        <div className="bg-indigo-50 border border-indigo-100 rounded-2xl p-5 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-5 shadow-sm animate-in fade-in slide-in-from-bottom-4 duration-500">
                            <div className="text-center sm:text-left">
                                <h3 className="text-indigo-900 font-bold text-[15px]">
                                    ¿Acabás de realizar el pago?
                                </h3>
                                <p className="text-indigo-700 text-sm mt-1 leading-relaxed">
                                    Ingresá a tu viaje para ver la asignación y la ubicación de la grúa en tiempo real.
                                </p>
                            </div>
                            <a 
                                href={`${process.env.CUSTOMER_SYSTEM_URL}/customer/request-ride?trip_id=${tripId}`} 
                                className="px-6 py-2.5 bg-indigo-600 text-white font-semibold rounded-xl shadow-sm hover:bg-indigo-700 active:scale-95 transition-all text-sm w-full sm:w-auto text-center whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
                            >
                                Ir a mi viaje
                            </a>
                        </div>
                    )}
                </div>

                <div className="flex justify-center w-full max-w-2xl mt-2 mb-8">
                    <Link 
                        href="/payments" 
                        className="px-6 py-3 bg-white border border-slate-200 text-slate-700 font-semibold rounded-xl shadow-sm hover:bg-slate-50 hover:text-slate-900 hover:border-slate-300 transition-all text-center text-sm w-full sm:w-auto min-w-[200px]"
                    >
                        Volver a mis pagos
                    </Link>
                </div>
            </div>
        );
    }
}