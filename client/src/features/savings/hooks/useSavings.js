import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useSelector } from "react-redux";

import {
  getSavingsDay,
  getSavingsHistory,
  getSavingsYear,
  getSavingsYears,
} from "../api/savings.api";
import { savingsKeys } from "./savingsKeys";

// Login returns the account id as _id
export const useSavingsUserId = () =>
  useSelector((state) => state.auth.user?._id);

export const useSavingsYears = () => {
  const userId = useSavingsUserId();

  return useQuery({
    queryKey: savingsKeys.years(userId),
    queryFn: getSavingsYears,
    enabled: Boolean(userId),
  });
};

export const useSavingsYear = (year) => {
  const userId = useSavingsUserId();

  return useQuery({
    queryKey: savingsKeys.year(userId, year),
    queryFn: () => getSavingsYear(year),
    enabled: Boolean(userId && year),
  });
};

export const useSavingsDay = (year, day) => {
  const userId = useSavingsUserId();

  return useQuery({
    queryKey: savingsKeys.day(userId, year, day),
    queryFn: () => getSavingsDay({ year, day }),
    enabled: Boolean(userId && year && day),
  });
};

export const useSavingsHistory = (year, filters, enabled) => {
  const userId = useSavingsUserId();

  return useInfiniteQuery({
    queryKey: savingsKeys.history(userId, year, filters),
    queryFn: ({ pageParam }) =>
      getSavingsHistory({ year, ...filters, cursor: pageParam }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: Boolean(userId && year) && enabled,
  });
};
