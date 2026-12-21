// Mercado Pago SDK client, shared by the payment page and the webhook
import { MercadoPagoConfig } from 'mercadopago';

export const client = new MercadoPagoConfig({ accessToken: process.env.MP_ACCESS_TOKEN as string });