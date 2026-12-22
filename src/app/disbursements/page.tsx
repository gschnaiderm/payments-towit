import React from "react";
import Link from "next/link";
import { ReadCookieUserInformation } from "@/app/lib/auth";
import TransactionCard from "@/components/TransactionCard";
import TransactionControlPanel from "@/components/TransactionControlBar";
import { getFilteredDisbursements } from "@/services/disbursement.service";

export const dynamic = "force-dynamic";

const ITEMS_PER_PAGE = 5;

// In Next.js 16, searchParams is a Promise
type SearchParams = Promise<{ 
    page?: string;
    search?: string;
    status?: string;
    sort?: string;
}>;

interface DashboardProps {
	searchParams: SearchParams;
}

export default async function DisbursementsPage({ searchParams }: DashboardProps) {
	// 1. Read the URL params and work out the current page
	const resolvedParams = await searchParams;
	const currentPage = Math.max(1, Number(resolvedParams.page) || 1);
	const searchTerm = resolvedParams.search;
	const statusFilter = resolvedParams.status;
	const sortParam = resolvedParams.sort;

	// 2. Get the internal id of the signed-in user
	const paymentsUser = await ReadCookieUserInformation("/payments");

	const { disbursements: displayDisbursements, hasNextPage } = await getFilteredDisbursements({
		userId: paymentsUser.id_user,
		search: searchTerm,
		status: statusFilter,
		sort: sortParam,
		page: currentPage,
		itemsPerPage: ITEMS_PER_PAGE
	});

	return (
		<div className="min-h-screen bg-slate-50 text-slate-900 pb-16">

			{/* Header */}
			<div className="bg-white border-b border-slate-200 py-8 mb-10">
				<div className="container mx-auto px-4 max-w-4xl">
					<TransactionControlPanel type="disbursements"/>

					<div className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 border border-blue-100 px-2.5 py-0.5 text-xs font-semibold text-blue-700 mb-3">
						Panel de Control
					</div>
					<h1 className="text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
						Mis Desembolsos
					</h1>
					<p className="text-sm text-slate-500 mt-1">
						Historial de liquidaciones filtrados cronológicamente.
					</p>
				</div>
			</div>

			{/* Main container */}
			<main className="container mx-auto px-4 max-w-4xl">
				<div className="w-full flex flex-col items-center gap-6">

					{/* Transaction cards, each one a link */}
					<div className="w-full flex flex-col items-center gap-6">
						{displayDisbursements.map((tx) => (
							<Link
								href={`/disbursements/${tx.trip_id}`}
								key={tx.trip_id}
								className="w-full flex justify-center group focus:outline-none"
							>
								{/* Hover lift and shadow; a slight press effect on touch screens (active:scale-[0.99]) */}
								<div className="w-full transition-all duration-200 hover:-translate-y-1 active:scale-[0.99] group-hover:shadow-xl rounded-2xl">
									<TransactionCard
										tripId={tx.trip_id || "S/D"}
										entityName={paymentsUser.fullName}
										amount={tx.amount}
										status={tx.status || "PENDING"}
										type={"DISBURSEMENT"}
									/>
								</div>
							</Link>
						))}
					</div>

					{/* Empty state */}
					{displayDisbursements.length === 0 && (
						<div className="text-center py-16 bg-white rounded-2xl border border-slate-200 border-dashed w-full">
							<p className="text-slate-500 font-medium">No se encontraron desembolsos en esta página.</p>
							{currentPage > 1 && (
								<Link href="/disbursements?page=1" className="text-blue-600 text-sm font-semibold hover:underline mt-2 inline-block">
									Volver a la página 1
								</Link>
							)}
						</div>
					)}

					{/* Pagination controls */}
					{displayDisbursements.length > 0 && (
						<div className="w-full flex items-center justify-between border-t border-slate-200 pt-6 mt-4">

							{/* Previous page */}
							{currentPage > 1 ? (
								<Link
									href={`/disbursements?page=${currentPage - 1}`}
									className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 shadow-sm transition-colors"
								>
									<svg className="w-5 h-5 mr-2 -ml-1 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
										<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
									</svg>
									Anterior
								</Link>
							) : (
								<div className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-slate-300 bg-slate-100 border border-slate-200 rounded-lg cursor-not-allowed select-none">
									<svg className="w-5 h-5 mr-2 -ml-1 text-slate-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
										<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
									</svg>
									Anterior
								</div>
							)}

							{/* Current page */}
							<span className="text-sm font-semibold text-slate-700 bg-white border border-slate-200 px-4 py-2 rounded-lg shadow-sm">
								Página {currentPage}
							</span>

							{/* Next page */}
							{hasNextPage ? (
								<Link
									href={`/disbursements?page=${currentPage + 1}`}
									className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 shadow-sm transition-colors"
								>
									Siguiente
									<svg className="w-5 h-5 ml-2 -mr-1 text-slate-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
										<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
									</svg>
								</Link>
							) : (
								<div className="inline-flex items-center justify-center px-4 py-2 text-sm font-medium text-slate-300 bg-slate-100 border border-slate-200 rounded-lg cursor-not-allowed select-none">
									Siguiente
									<svg className="w-5 h-5 ml-2 -mr-1 text-slate-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
										<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
									</svg>
								</div>
							)}

						</div>
					)}

				</div>
			</main>
		</div>
	);
}