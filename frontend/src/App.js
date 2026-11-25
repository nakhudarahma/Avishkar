import React from "react";
import "@/App.css";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { ThemeProvider } from "@/lib/theme";
import { RoleProvider } from "@/lib/role";
import { RealtimeProvider } from "@/lib/realtime";
import { DemoStoreProvider } from "@/lib/demoStore";
import Layout from "@/components/Layout";
import ProtectedRoute from "@/components/ProtectedRoute";

// Citizen
import Home from "@/pages/Home";
import Report from "@/pages/Report";
import MyCases from "@/pages/MyCases";
import CaseDetails from "@/pages/CaseDetails";
import Analysis from "@/pages/Analysis";
import Profile from "@/pages/Profile";
import Notifications from "@/pages/Notifications";
import SafetyGuidelines from "@/pages/SafetyGuidelines";
import Login from "@/pages/Login";
import Onboarding from "@/pages/Onboarding";

// Level 1
import L1Home from "@/pages/l1/L1Home";
import L1Dispatch from "@/pages/l1/L1Dispatch";
import L1Requests from "@/pages/l1/L1Requests";
import L1Cases from "@/pages/l1/L1Cases";
import L1Safety from "@/pages/l1/L1Safety";
import L1Profile from "@/pages/l1/L1Profile";
import L1Signup from "@/pages/l1/L1Signup";

// Level 2
import L2Home from "@/pages/l2/L2Home";
import L2Assistance from "@/pages/l2/L2Assistance";
import L2Cases from "@/pages/l2/L2Cases";
import L2Safety from "@/pages/l2/L2Safety";
import L2Profile from "@/pages/l2/L2Profile";
import L2Signup from "@/pages/l2/L2Signup";

// Level 3
import L3Home from "@/pages/l3/L3Home";
import L3Cases from "@/pages/l3/L3Cases";
import L3MyCases from "@/pages/l3/L3MyCases";
import L3Safety from "@/pages/l3/L3Safety";
import L3Profile from "@/pages/l3/L3Profile";
import L3Login from "@/pages/l3/L3Login";
import L3Invite from "@/pages/l3/L3Invite";

// NGO
import NGOHome from "@/pages/ngo/NGOHome";
import NGOCases from "@/pages/ngo/NGOCases";
import NGOAssigned from "@/pages/ngo/NGOAssigned";
import NGOImpact from "@/pages/ngo/NGOImpact";
import NGOProfile from "@/pages/ngo/NGOProfile";
import NGOProfessionals from "@/pages/ngo/NGOProfessionals";
import NGOSignup from "@/pages/ngo/NGOSignup";

function App() {
    return (
        <ThemeProvider>
            <RoleProvider>
                <RealtimeProvider>
                    <DemoStoreProvider>
                        <BrowserRouter>
                    <Routes>
                        {/* Public auth & safety routes */}
                        <Route path="/login" element={<Login />} />
                        <Route path="/reset-password" element={<Navigate to="/login" replace />} />
                        <Route path="/l3/login" element={<L3Login />} />
                        <Route path="/l3/invite" element={<L3Invite />} />
                        <Route path="/safety" element={<SafetyGuidelines />} />

                        {/* Authenticated onboarding & role applications */}
                        <Route
                            path="/onboarding"
                            element={
                                <ProtectedRoute>
                                    <Onboarding />
                                </ProtectedRoute>
                            }
                        />
                        <Route
                            path="/l1/signup"
                            element={
                                <ProtectedRoute>
                                    <L1Signup />
                                </ProtectedRoute>
                            }
                        />
                        <Route
                            path="/l2/signup"
                            element={
                                <ProtectedRoute allowedRoles={["pcrn_l1"]}>
                                    <L2Signup />
                                </ProtectedRoute>
                            }
                        />
                        <Route
                            path="/ngo/signup"
                            element={
                                <ProtectedRoute>
                                    <NGOSignup />
                                </ProtectedRoute>
                            }
                        />

                        <Route element={<Layout />}>
                            {/* Public safety route inside shell */}
                            <Route path="/safety" element={<SafetyGuidelines />} />

                            {/* Authenticated Citizen routes */}
                            <Route element={<ProtectedRoute />}>
                                <Route index element={<Home />} />
                                <Route path="/home" element={<Navigate to="/" replace />} />
                                <Route path="/report" element={<Report />} />
                                <Route path="/cases" element={<MyCases />} />
                                <Route path="/cases/:caseId" element={<CaseDetails />} />
                                <Route path="/analysis" element={<Analysis />} />
                                <Route path="/profile" element={<Profile />} />
                                <Route path="/notifications" element={<Notifications />} />
                            </Route>

                            {/* Level 1 (requires approved pcrn_l1 or admin role) */}
                            <Route element={<ProtectedRoute allowedRoles={["pcrn_l1"]} />}>
                                <Route path="/l1" element={<L1Home />} />
                                <Route path="/l1/dispatch" element={<L1Dispatch />} />
                                <Route path="/l1/requests" element={<L1Requests />} />
                                <Route path="/l1/cases" element={<L1Cases />} />
                                <Route path="/l1/safety" element={<L1Safety />} />
                                <Route path="/l1/profile" element={<L1Profile />} />
                            </Route>

                            {/* Level 2 (requires approved pcrn_l2 or admin role) */}
                            <Route element={<ProtectedRoute allowedRoles={["pcrn_l2"]} />}>
                                <Route path="/l2" element={<L2Home />} />
                                <Route path="/l2/assistance" element={<L2Assistance />} />
                                <Route path="/l2/cases" element={<L2Cases />} />
                                <Route path="/l2/safety" element={<L2Safety />} />
                                <Route path="/l2/profile" element={<L2Profile />} />
                            </Route>

                            {/* Level 3 (requires approved pcrn_l3 or admin role) */}
                            <Route element={<ProtectedRoute allowedRoles={["pcrn_l3"]} loginPath="/l3/login" />}>
                                <Route path="/l3" element={<L3Home />} />
                                <Route path="/l3/cases" element={<L3Cases />} />
                                <Route path="/l3/mycases" element={<L3MyCases />} />
                                <Route path="/l3/analysis" element={<Analysis />} />
                                <Route path="/l3/safety" element={<L3Safety />} />
                                <Route path="/l3/profile" element={<L3Profile />} />
                            </Route>

                            {/* NGO (requires approved ngo or admin role) */}
                            <Route element={<ProtectedRoute allowedRoles={["ngo"]} />}>
                                <Route path="/ngo" element={<NGOHome />} />
                                <Route path="/ngo/cases" element={<NGOCases />} />
                                <Route path="/ngo/assigned" element={<NGOAssigned />} />
                                <Route path="/ngo/impact" element={<NGOImpact />} />
                                <Route path="/ngo/profile" element={<NGOProfile />} />
                                <Route path="/ngo/professionals" element={<NGOProfessionals />} />
                            </Route>

                            <Route path="*" element={<Navigate to="/" replace />} />
                        </Route>
                    </Routes>
                    </BrowserRouter>
                    <Toaster richColors position="top-center" />
                </DemoStoreProvider>
                </RealtimeProvider>
            </RoleProvider>
        </ThemeProvider>
    );
}

export default App;
