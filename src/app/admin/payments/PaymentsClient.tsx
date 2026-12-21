'use client'

import React from "react";
import DataView, { ColumnDef, ActionDef } from "@/components/admin/DataView";
import { adminCancelPaymentAction } from "../actions";
import type { PaymentRow } from "@/db/schema";

interface PaymentsClientProps {
  data: PaymentRow[];
}

export default function PaymentsClient({ data }: PaymentsClientProps) {
  // Columns are defined here, in the client component, because they contain render functions
  const columns: ColumnDef<PaymentRow>[] = [
    { 
      header: "ID Transacción", 
      cell: (row) => <span className="font-mono text-xs text-gray-500">{row.transaction_id.split('-')[0]}...</span> 
    },
    { header: "Viaje (Trip ID)", 
      accessorKey: "trip_id",
      hiddenOnMobile: true
    },
    { 
      header: "Usuario ID", 
      accessorKey: "id_user", 
      hiddenOnMobile: true 
    },
    { 
      header: "Monto", 
      cell: (row) => <span className="font-semibold text-gray-900">${Number(row.amount).toFixed(2)}</span> 
    },
    { 
      header: "Estado", 
      cell: (row) => (
        <span className={`px-2.5 py-1 text-xs font-medium rounded-full ${row.status === 'COMPLETED' ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-800'}`}>
          {row.status}
        </span>
      )
    },
    { 
      header: "ID Externo", 
      cell: (row) => (
        <span className="font-mono text-xs text-gray-400">
          {row.external_id ? row.external_id : 'N/A'}
        </span>
      ),
      hiddenOnMobile: true 
    },
    { 
      header: "Fecha", 
      cell: (row) => (
        <time suppressHydrationWarning className="text-gray-500">
          {new Date(row.created_at).toLocaleString(undefined, { 
            day: '2-digit', 
            month: 'short', 
            hour: '2-digit', 
            minute: '2-digit' 
          })}
        </time> 
      )
    },
    { 
      header: "Borrado en", 
      cell: (row) => (
        row.deleted_at ? (
          <time suppressHydrationWarning className="text-red-500 font-medium">
            {new Date(row.deleted_at).toLocaleString(undefined, { day: '2-digit', month: 'short' })}
          </time> 
        ) : <span className="text-gray-300">-</span>
      ),
      hiddenOnMobile: true 
    },
  ];

  const actions: ActionDef[] = [
    {
      label: "Anular Pago Seleccionado",
      variant: "danger",
      requireSelection: true,
      onAction: async (selectedId: string) => {
        return await adminCancelPaymentAction(selectedId);
      }
    }
  ];

  return (
    <DataView 
      title="Historial de Pagos Activos"
      data={data} 
      columns={columns} 
      actions={actions}
      keyExtractor={(row) => row.transaction_id} 
    />
  );
}